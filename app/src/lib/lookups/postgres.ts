// Server-only: the database lookups for a PostgreSQL connection string
// stored in the vault (Neon, Railway, AWS RDS, Supabase's pooler…).
//
// What it does, and nothing else:
// - connects with a short timeout and opens a READ ONLY transaction
//   with a statement timeout, then rolls it back;
// - runs fixed queries against information_schema / version(). No SQL
//   is ever taken from a person or from Claude, and no table rows are
//   read, only the structure;
// - refuses addresses on private networks (checked after DNS lookup),
//   so a saved string can't make UnyBase's server reach inside a
//   network.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Client } from "pg";
import { LookupError } from "./errors";
import { redactText } from "./redact";

export type PgOptions = { allowPrivate?: boolean };

function privateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return privateV4(ip);
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === "::" || x === "::1") return true;
    if (x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb")) return true;
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return privateV4(mapped[1]);
    return false;
  }
  return true;
}

export function parseConnection(conn: string): { host: string; port: number } {
  let u: URL;
  try {
    u = new URL(conn.trim());
  } catch {
    throw new LookupError("The connection string isn't valid. It should look like postgresql://user:password@host:5432/database.");
  }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") {
    throw new LookupError("Only PostgreSQL connection strings (postgresql://…) are supported.");
  }
  const host = decodeURIComponent(u.hostname).replace(/^\[|\]$/g, "");
  if (!host || host.includes(",")) throw new LookupError("The connection string needs exactly one host.");
  if (u.searchParams.has("host") || host.startsWith("/")) throw new LookupError("Socket connections aren't supported; use a host name.");
  return { host, port: Number(u.port || 5432) };
}

async function assertPublic(host: string): Promise<void> {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
    throw new LookupError("That database address is on a private network, which UnyBase doesn't connect to.");
  }
  let addrs: string[];
  if (isIP(host)) addrs = [host];
  else {
    try {
      addrs = (await lookup(host, { all: true })).map((a) => a.address);
    } catch {
      throw new LookupError(`Couldn't find the database host ${host}. Check the connection string.`);
    }
  }
  if (!addrs.length || addrs.some(isPrivateAddress)) {
    throw new LookupError("That database address is on a private network, which UnyBase doesn't connect to.");
  }
}

function friendly(e: unknown, conn: string): string {
  const err = e as { code?: string; message?: string };
  const code = err?.code ?? "";
  const msg = err?.message ?? "";
  if (e instanceof LookupError) return e.message;
  if (code === "28P01" || code === "28000") return "The database rejected the user name or password.";
  if (code === "3D000") return "That database name doesn't exist on the server.";
  if (code === "57014") return "The database took too long to answer.";
  if (code === "ENOTFOUND") return "Couldn't find the database host. Check the connection string.";
  if (code === "ENETUNREACH" || code === "EHOSTUNREACH" || /ENETUNREACH|EHOSTUNREACH/.test(msg)) {
    return "Couldn't reach the database. If its address only works over IPv6 (Supabase direct connections do), use the connection pooler string instead.";
  }
  if (code === "ECONNREFUSED" || code === "ETIMEDOUT" || /timeout/i.test(msg)) {
    return "Couldn't reach the database. Check it accepts connections from the internet.";
  }
  if (/self[- ]signed|unable to verify|certificate/i.test(msg) || /CERT|SELF_SIGNED/.test(code)) {
    return "The database's certificate couldn't be verified. If it uses its own certificate (Supabase direct, AWS RDS), add ?sslmode=no-verify to the connection string on the card.";
  }
  if (/does not support SSL|SSL off|no pg_hba.conf entry.*SSL off/i.test(msg)) {
    return "The database refused the connection settings. Check whether it needs ?sslmode=require or ?sslmode=disable.";
  }
  return `The database answered with an error: ${redactText(msg, [conn]).text.slice(0, 200)}`;
}

async function readOnly<T>(conn: string, opts: PgOptions, fn: (c: Client) => Promise<T>): Promise<T> {
  const { host } = parseConnection(conn);
  if (!opts.allowPrivate) await assertPublic(host);
  const client = new Client({
    connectionString: conn,
    connectionTimeoutMillis: 8000,
    query_timeout: 12000,
    application_name: "UnyBase lookup (read-only)",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 10000");
    const result = await fn(client);
    await client.query("ROLLBACK");
    return result;
  } catch (e) {
    throw new LookupError(friendly(e, conn));
  } finally {
    await client.end().catch(() => {});
  }
}

export async function checkPostgres(conn: string | null, opts: PgOptions = {}): Promise<{ status: "healthy" | "failed" | "unknown"; detail: string }> {
  if (!conn) return { status: "unknown", detail: "No connection string stored." };
  try {
    const r = await readOnly(conn, opts, (c) =>
      c.query<{ who: string; v: string }>("select current_user as who, current_setting('server_version') as v")
    );
    return { status: "healthy", detail: `Connected read-only as ${r.rows[0]?.who ?? "unknown"} (PostgreSQL ${r.rows[0]?.v ?? "?"}).` };
  } catch (e) {
    return { status: "failed", detail: e instanceof Error ? e.message : "Couldn't connect." };
  }
}

const SCHEMA_SQL = `
select c.table_schema as schema,
       c.table_name as name,
       case t.table_type when 'BASE TABLE' then 'Table' when 'VIEW' then 'View' when 'FOREIGN' then 'Foreign table' else t.table_type end as kind,
       count(*)::int as n,
       string_agg(c.column_name || ' ' || c.data_type, ', ' order by c.ordinal_position) as cols
from information_schema.columns c
join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
where c.table_schema not in ('pg_catalog', 'information_schema')
  and c.table_schema not like 'pg\\_%'
group by 1, 2, 3
order by 1, 2
limit 2001`;

export async function postgresSchema(
  conn: string | null,
  opts: PgOptions = {}
): Promise<{ rows: string[][]; truncated: boolean }> {
  if (!conn) throw new LookupError("No connection string is stored on this card.");
  const r = await readOnly(conn, opts, (c) =>
    c.query<{ schema: string; name: string; kind: string; n: number; cols: string }>(SCHEMA_SQL)
  );
  const truncated = r.rows.length > 2000;
  return {
    rows: r.rows.slice(0, 2000).map((x) => [x.schema, x.name, x.kind, String(x.n), x.cols]),
    truncated,
  };
}

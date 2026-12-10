// The MCP server behind /api/mcp, written against the spec directly
// rather than an SDK so it stays small and auditable.
//
// It serves both eras of the protocol:
// - modern (2026-07-28): stateless; every request carries its version in
//   params._meta and the MCP-Protocol-Version header; server/discover;
//   results carry resultType.
// - legacy (2025-03-26 … 2025-11-25): initialize handshake, then
//   tools/list and tools/call; no sessions are minted.
//
// Every tool only reads. Keys never appear in any result.

import { LOOKUPS, type ExploreResult, type LookupTable } from "../lookups/catalog";
import type { CredentialSummary } from "./access";

export const MODERN_VERSIONS = ["2026-07-28"];
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const SERVER_INFO = { name: "unybase", title: "UnyBase", version: "1.0.0" };

export const INSTRUCTIONS =
  "UnyBase is Unywebs' vault for the API keys behind client apps. Use list_credentials to find a credential and its id, " +
  "then run_lookup to get IDs (ClickUp lists, GitHub repositories, Vercel projects, systeme.io tags, Supabase and Postgres tables), " +
  "or explore_api for one read-only GET to that service. Keys are never returned, nothing can be changed, and every " +
  "lookup is recorded in the credential's history in UnyBase. get_systems_map shows how a client's apps connect to the " +
  "services and accounts behind them. get_backend_map describes how UnyBase itself is built.";

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER = "io.modelcontextprotocol/serverInfo";

export class ToolError extends Error {}

export type ToolDeps = {
  listCredentials(filter: { client?: string; provider?: string }): Promise<CredentialSummary[]>;
  runLookup(credentialId: string, lookupId: string): Promise<LookupTable>;
  explore(credentialId: string, path: string): Promise<ExploreResult>;
  backendMap(): string;
  systemsMap(client: string | undefined): Promise<string>;
};

const ALL_LOOKUP_IDS = Object.values(LOOKUPS).flatMap((l) => (l ?? []).map((x) => x.id));

export const TOOLS = [
  {
    name: "list_credentials",
    title: "List credentials",
    description:
      "List the credentials in UnyBase you can use, grouped by client: name, provider, system, health, and which lookups each supports. Never returns keys. Filter by client (email or system name) or provider (e.g. clickup, vercel).",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string", description: "Part of the client's email or system name to filter by." },
        provider: { type: "string", description: "Provider to filter by, e.g. clickup, github, vercel, systeme, supabase." },
      },
      additionalProperties: false,
    },
    annotations: { title: "List credentials", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "run_lookup",
    title: "Run a lookup",
    description:
      "Run a ready-made, read-only lookup with a stored credential and get a table of names and IDs. clickup.hierarchy: workspaces, spaces, folders and lists with IDs. github.repos: repositories. vercel.projects: teams and projects. systeme.tags: tags. supabase.tables: tables and columns (needs a service role or secret key). postgres.schema: a database's tables and columns over a read-only connection, never rows. The key stays in UnyBase.",
    inputSchema: {
      type: "object",
      properties: {
        credential_id: { type: "string", description: "The credential's id from list_credentials." },
        lookup: { type: "string", enum: ALL_LOOKUP_IDS, description: "Which lookup to run; it must match the credential's provider." },
      },
      required: ["credential_id", "lookup"],
      additionalProperties: false,
    },
    annotations: { title: "Run a lookup", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "explore_api",
    title: "Read from a service's API",
    description:
      "Send one read-only GET request to the credential's own service (for example /api/v2/team on ClickUp) and get the answer, with anything key-shaped hidden. Use it for details no lookup covers. Requests can't go to other hosts, endpoints that return secret values are refused, and JSON answers over 1 MB are withheld; ask for less with query parameters.",
    inputSchema: {
      type: "object",
      properties: {
        credential_id: { type: "string", description: "The credential's id from list_credentials." },
        path: { type: "string", description: "Path and query on the service, starting with /, e.g. /api/v2/team or /v9/projects?limit=5." },
      },
      required: ["credential_id", "path"],
      additionalProperties: false,
    },
    annotations: { title: "Read from a service's API", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "get_systems_map",
    title: "A client's systems map",
    description:
      "How a workspace's apps (systems) connect to the websites, credentials and domains they use and the accounts behind them, with health, renewal dates and what changed since the last saved snapshot. Names only, never keys. Pass client (part of the workspace's email or a system's name); leave it out to list the workspaces you can see.",
    inputSchema: {
      type: "object",
      properties: { client: { type: "string", description: "Part of the workspace owner's email, or a system's name." } },
      additionalProperties: false,
    },
    annotations: { title: "A client's systems map", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_backend_map",
    title: "UnyBase backend map",
    description:
      "How UnyBase itself is built: its parts on Vercel and Supabase, outside services, every API route with who can call it, and every setting it reads (names only). Use it when building on or diagnosing UnyBase.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "UnyBase backend map", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

// ---- Formatting answers for the model ----

const MAX_TEXT = 90_000;

function clip(text: string): string {
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + "\n… (cut off; filter or narrow the request)" : text;
}

export function credentialsText(list: CredentialSummary[]): string {
  if (!list.length) return "No credentials found that you can use. Check the filter, or ask the client for a grant in UnyBase.";
  const byClient = new Map<string, CredentialSummary[]>();
  for (const c of list) byClient.set(c.client, [...(byClient.get(c.client) ?? []), c]);
  const out: string[] = [];
  for (const [client, items] of byClient) {
    out.push(`Client: ${client}`);
    for (const c of items) {
      const lookups = c.lookups.length ? c.lookups.map((l) => `${l.id} (${l.label})`).join(", ") : "none";
      out.push(
        `- ${c.name} — ${c.provider}${c.system ? `, system "${c.system}"` : ""}, ${c.account} account, ${c.health}. id: ${c.id}. Lookups: ${lookups}. Explorer: ${c.explorer ?? "not available"}`
      );
    }
    out.push("");
  }
  return out.join("\n").trim();
}

export function tableText(t: LookupTable): string {
  const lines = [`${t.title} — ${t.rows.length} rows${t.truncated ? " (partial)" : ""}.`];
  for (const n of t.notes) lines.push(`Note: ${n}`);
  lines.push("", t.columns.map((c) => c.label).join(" | "));
  for (const r of t.rows.slice(0, 2000)) lines.push(r.join(" | "));
  if (t.rows.length > 2000) lines.push(`… ${t.rows.length - 2000} more rows not shown.`);
  return clip(lines.join("\n"));
}

export function exploreText(r: ExploreResult): string {
  const head = `GET ${r.url} → ${r.status}${r.contentType ? ` (${r.contentType})` : ""}${r.hidden ? `, ${r.hidden} value(s) hidden` : ""}`;
  const redirect = r.redirectedTo ? `\nRedirects to ${r.redirectedTo}` : "";
  return clip(`${head}${redirect}\n\n${r.body || "(empty answer)"}`);
}

// ---- JSON-RPC ----

type Json = Record<string, unknown>;
type Out = { status: number; body?: unknown };

const err = (id: unknown, code: number, message: string, data?: unknown) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: data === undefined ? { code, message } : { code, message, data },
});

function decodeHeaderValue(v: string): string {
  const m = v.match(/^=\?base64\?(.*)\?=$/);
  if (!m) return v;
  try {
    return Buffer.from(m[1], "base64").toString("utf8");
  } catch {
    return "\u0000invalid";
  }
}

function textResult(text: string, structured?: unknown, isError = false) {
  const r: Json = { content: [{ type: "text", text }] };
  if (structured !== undefined) r.structuredContent = structured;
  if (isError) r.isError = true;
  return r;
}

async function callTool(name: string, args: Json, deps: ToolDeps): Promise<Json | null> {
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : undefined);
  try {
    switch (name) {
      case "list_credentials": {
        const list = await deps.listCredentials({ client: str("client"), provider: str("provider") });
        return textResult(credentialsText(list), { credentials: list });
      }
      case "run_lookup": {
        const id = str("credential_id");
        const lookup = str("lookup");
        if (!id || !lookup) return textResult("credential_id and lookup are required.", undefined, true);
        const t = await deps.runLookup(id, lookup);
        return textResult(tableText(t), {
          title: t.title,
          columns: t.columns.map((c) => c.label),
          rows: t.rows,
          notes: t.notes,
          truncated: t.truncated,
        });
      }
      case "explore_api": {
        const id = str("credential_id");
        const path = str("path");
        if (!id || !path) return textResult("credential_id and path are required.", undefined, true);
        const r = await deps.explore(id, path);
        return textResult(exploreText(r), { url: r.url, status: r.status, contentType: r.contentType, truncated: r.truncated });
      }
      case "get_backend_map":
        return textResult(deps.backendMap());
      case "get_systems_map": {
        const client = typeof args.client === "string" && args.client.trim() ? args.client.trim().slice(0, 200) : undefined;
        return textResult(await deps.systemsMap(client));
      }
      default:
        return null;
    }
  } catch (e) {
    if (e instanceof ToolError) return textResult(e.message, undefined, true);
    console.error("[mcp] tool failed", e);
    return textResult("Something went wrong on UnyBase's side.", undefined, true);
  }
}

async function handleOne(msg: unknown, headers: Headers, deps: ToolDeps): Promise<Out> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return { status: 400, body: err(null, -32600, "Invalid Request") };
  const m = msg as Json;
  if (m.jsonrpc !== "2.0") return { status: 400, body: err(m.id, -32600, "Invalid Request") };
  // Notifications and client responses: accepted, nothing to say.
  if (!("id" in m) || m.id === null || typeof m.method !== "string") return { status: 202 };

  const id = m.id;
  const method = m.method as string;
  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Json;
  const meta = (params._meta && typeof params._meta === "object" ? params._meta : {}) as Json;
  const metaVersion = typeof meta[META_VERSION] === "string" ? (meta[META_VERSION] as string) : null;
  const headerVersion = headers.get("mcp-protocol-version");
  const supported = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

  // ---- Modern requests ----
  if (metaVersion) {
    if (headerVersion && headerVersion !== metaVersion) {
      return { status: 400, body: err(id, -32020, `Header mismatch: MCP-Protocol-Version '${headerVersion}' does not match _meta '${metaVersion}'`) };
    }
    if (!MODERN_VERSIONS.includes(metaVersion)) {
      return { status: 400, body: err(id, -32022, "Unsupported protocol version", { supported, requested: metaVersion }) };
    }
    const hMethod = headers.get("mcp-method");
    if (hMethod && hMethod !== method) {
      return { status: 400, body: err(id, -32020, `Header mismatch: Mcp-Method '${hMethod}' does not match body '${method}'`) };
    }
    const hName = headers.get("mcp-name");
    if (hName && method === "tools/call" && decodeHeaderValue(hName) !== params.name) {
      return { status: 400, body: err(id, -32020, "Header mismatch: Mcp-Name does not match params.name") };
    }
    const done = (result: Json) => ({
      status: 200,
      body: { jsonrpc: "2.0", id, result: { resultType: "complete", ...result, _meta: { [META_SERVER]: SERVER_INFO } } },
    });
    switch (method) {
      case "server/discover":
        return done({
          supportedVersions: supported,
          capabilities: { tools: {} },
          instructions: INSTRUCTIONS,
          ttlMs: 3_600_000,
          cacheScope: "private",
        });
      case "tools/list":
        return done({ tools: TOOLS, ttlMs: 3_600_000, cacheScope: "private" });
      case "tools/call": {
        const r = await callTool(String(params.name ?? ""), (params.arguments ?? {}) as Json, deps);
        if (!r) return { status: 200, body: err(id, -32602, `Unknown tool: ${String(params.name ?? "")}`) };
        return done(r);
      }
      default:
        return { status: 404, body: err(id, -32601, `Method not found: ${method}`) };
    }
  }

  // ---- Legacy requests ----
  if (headerVersion && !supported.includes(headerVersion)) {
    return { status: 400, body: err(id, -32600, `Unsupported MCP-Protocol-Version: ${headerVersion}. Supported: ${supported.join(", ")}`) };
  }
  const ok = (result: Json) => ({ status: 200, body: { jsonrpc: "2.0", id, result } });
  switch (method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const version = LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0];
      return ok({ protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case "ping":
      return ok({});
    case "server/discover":
      return ok({ supportedVersions: supported, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const r = await callTool(String(params.name ?? ""), (params.arguments ?? {}) as Json, deps);
      if (!r) return { status: 200, body: err(id, -32602, `Unknown tool: ${String(params.name ?? "")}`) };
      return ok(r);
    }
    default:
      return { status: 200, body: err(id, -32601, `Method not found: ${method}`) };
  }
}

export async function handleMcp(body: unknown, headers: Headers, deps: ToolDeps): Promise<Out> {
  if (Array.isArray(body)) {
    // Batches were allowed in 2025-03-26.
    if (!body.length) return { status: 400, body: err(null, -32600, "Invalid Request") };
    const results = [];
    for (const m of body) {
      const r = await handleOne(m, headers, deps);
      if (r.body) results.push(r.body);
    }
    return results.length ? { status: 200, body: results } : { status: 202 };
  }
  return handleOne(body, headers, deps);
}

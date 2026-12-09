// Server-only: runs a lookup or an explorer request with a decrypted
// vault credential. The credential is passed in, used for the requests
// and never returned; every answer goes through redact.ts on the way
// out. Only GET requests are ever made.
//
// Used by /api/integrations/lookup, which checks who is asking and
// writes the audit log.

import type { AuthScheme, IntegrationType } from "../integrations";
import {
  blockedReason,
  explorerTarget,
  findLookup,
  safeOrigin,
  type ExploreResult,
  type LookupColumn,
  type LookupTable,
} from "./catalog";
import { redactJson, redactText } from "./redact";
import { LookupError } from "./errors";
import { postgresSchema } from "./postgres";

export { LookupError };

export type LookupContext = {
  type: IntegrationType;
  credential: string | null;
  baseUrl: string | null;
  authScheme: AuthScheme;
  authParamName: string | null;
  providerName: string;
};


// ---- Requests ----

// Lookups stop early rather than run into the provider's rate limit or
// the 60-second function limit; a partial answer says so.
class Budget {
  requests = 0;
  constructor(
    readonly maxRequests: number,
    readonly deadline: number
  ) {}
  get spent(): boolean {
    return this.requests >= this.maxRequests || Date.now() > this.deadline;
  }
}

function authHeaders(ctx: LookupContext): Record<string, string> {
  const h: Record<string, string> = { Accept: "application/json" };
  const c = ctx.credential;
  switch (ctx.type) {
    case "clickup":
      if (c) h.Authorization = c;
      break;
    case "github_pat":
      if (c) h.Authorization = `Bearer ${c}`;
      h.Accept = "application/vnd.github+json";
      h["X-GitHub-Api-Version"] = "2022-11-28";
      h["User-Agent"] = "UnyBase-Lookup";
      break;
    case "vercel":
      if (c) h.Authorization = `Bearer ${c}`;
      break;
    case "systeme_io":
      if (c) h["X-API-Key"] = c;
      break;
    case "supabase":
      if (c) {
        h.apikey = c;
        // Legacy keys are JWTs and go in Authorization too; the newer
        // sb_secret_/sb_publishable_ keys only go in the apikey header.
        if (c.startsWith("eyJ")) h.Authorization = `Bearer ${c}`;
      }
      break;
    case "generic_http":
      if (c) h.Authorization = `Bearer ${c}`;
      break;
    case "custom":
      if (c && ctx.authScheme === "bearer") h.Authorization = `Bearer ${c}`;
      else if (c && ctx.authScheme === "basic") h.Authorization = `Basic ${c}`;
      else if (c && ctx.authScheme === "header" && ctx.authParamName) h[ctx.authParamName] = c;
      break;
  }
  return h;
}

// Query-parameter auth (custom providers only) is added to the URL that
// is fetched, never to the URL that is shown or logged.
function withQueryAuth(ctx: LookupContext, url: URL): URL {
  if (ctx.type === "custom" && ctx.authScheme === "query" && ctx.authParamName && ctx.credential) {
    const u = new URL(url.toString());
    u.searchParams.set(ctx.authParamName, ctx.credential);
    return u;
  }
  return url;
}

function friendlyStatus(provider: string, status: number): string {
  if (status === 401) return `${provider} rejected the key (401). It may have expired or been revoked; use Check on the card to confirm.`;
  if (status === 403) return `${provider} says this key isn't allowed to read that (403).`;
  if (status === 404) return `${provider} couldn't find that (404).`;
  if (status === 429) return `${provider} asked UnyBase to slow down. Wait a minute and try again.`;
  return `${provider} returned an error (${status}).`;
}

function waitMs(res: Response): number {
  const retryAfter = Number(res.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) {
    const ms = reset > 1e12 ? reset - Date.now() : reset * 1000 - Date.now();
    if (ms > 0) return ms;
  }
  return 5000;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(ctx: LookupContext, budget: Budget, url: string): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    budget.requests++;
    const res = await fetch(url, {
      headers: authHeaders(ctx),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (res.status === 429 && attempt === 0) {
      const ms = waitMs(res);
      if (ms <= 10_000 && Date.now() + ms < budget.deadline) {
        await sleep(ms);
        continue;
      }
    }
    if (!res.ok) throw new LookupError(friendlyStatus(ctx.providerName, res.status));
    try {
      return await res.json();
    } catch {
      throw new LookupError(`${ctx.providerName} sent back something that isn't JSON.`);
    }
  }
  throw new LookupError(friendlyStatus(ctx.providerName, 429));
}

// ---- Small helpers for loosely typed provider JSON ----

type Obj = Record<string, unknown>;

function arr(json: unknown, key?: string): Obj[] {
  const v = key && json && typeof json === "object" ? (json as Obj)[key] : json;
  return Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Obj[]) : [];
}

function str(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v);
}

function day(v: unknown): string {
  const s = str(v);
  return s ? s.slice(0, 10) : "";
}

function table(
  lookup: string,
  title: string,
  columns: LookupColumn[],
  rows: string[][],
  notes: string[],
  truncated: boolean,
  budget: Budget,
  secrets: Array<string | null>
): LookupTable {
  let hidden = 0;
  const clean = rows.map((r) =>
    r.map((cell) => {
      const x = redactText(cell, secrets);
      hidden += x.hidden;
      return x.text;
    })
  );
  return { lookup, title, columns, rows: clean, notes, truncated, hidden, requests: budget.requests };
}

// ---- The lookups ----

async function clickupHierarchy(ctx: LookupContext, budget: Budget): Promise<LookupTable> {
  const base = "https://api.clickup.com/api/v2";
  const rows: string[][] = [];
  let truncated = false;

  const teams = arr(await getJson(ctx, budget, `${base}/team`), "teams");
  outer: for (const team of teams) {
    if (budget.spent) {
      truncated = true;
      break;
    }
    const spaces = arr(await getJson(ctx, budget, `${base}/team/${str(team.id)}/space?archived=false`), "spaces");
    for (const space of spaces) {
      if (budget.spent) {
        truncated = true;
        break outer;
      }
      const ws = [str(team.name), str(team.id), str(space.name), str(space.id)];
      const folders = arr(await getJson(ctx, budget, `${base}/space/${str(space.id)}/folder?archived=false`), "folders");
      for (const folder of folders) {
        let lists = arr(folder.lists);
        if (!lists.length || !lists.every((l) => l.id)) {
          if (budget.spent) {
            truncated = true;
            break outer;
          }
          lists = arr(await getJson(ctx, budget, `${base}/folder/${str(folder.id)}/list?archived=false`), "lists");
        }
        if (!lists.length) rows.push([...ws, str(folder.name), str(folder.id), "(no lists)", ""]);
        for (const l of lists) rows.push([...ws, str(folder.name), str(folder.id), str(l.name), str(l.id)]);
      }
      if (budget.spent) {
        truncated = true;
        break outer;
      }
      const loose = arr(await getJson(ctx, budget, `${base}/space/${str(space.id)}/list?archived=false`), "lists");
      for (const l of loose) rows.push([...ws, "(no folder)", "", str(l.name), str(l.id)]);
      if (!folders.length && !loose.length) rows.push([...ws, "", "", "(empty space)", ""]);
    }
  }

  const notes = [
    "A ClickUp token sees what its owner can see. Lists in spaces the owner hasn't joined won't appear.",
    "Archived spaces, folders and lists are left out.",
  ];
  if (truncated) notes.unshift(`Stopped after ${budget.requests} requests to stay inside ClickUp's rate limit. Run it again in a minute to continue, or use the explorer for one space.`);
  if (!teams.length) notes.unshift("This token can't see any workspaces.");

  return table(
    "clickup.hierarchy",
    "ClickUp lists and IDs",
    [
      { label: "Workspace" },
      { label: "Workspace ID", id: true },
      { label: "Space" },
      { label: "Space ID", id: true },
      { label: "Folder" },
      { label: "Folder ID", id: true },
      { label: "List" },
      { label: "List ID", id: true },
    ],
    rows,
    notes,
    truncated,
    budget,
    [ctx.credential]
  );
}

async function githubRepos(ctx: LookupContext, budget: Budget): Promise<LookupTable> {
  const rows: string[][] = [];
  let truncated = false;
  for (let page = 1; page <= 10; page++) {
    if (budget.spent) {
      truncated = true;
      break;
    }
    const repos = arr(await getJson(ctx, budget, `https://api.github.com/user/repos?per_page=100&page=${page}&sort=updated`));
    for (const r of repos) {
      rows.push([str(r.full_name), str(r.id), r.private ? "Private" : "Public", str(r.default_branch), day(r.pushed_at)]);
    }
    if (repos.length < 100) break;
    if (page === 10) truncated = true;
  }
  const notes = ["Fine-grained tokens only see the repositories they were given access to."];
  if (truncated) notes.unshift("Showing the 1,000 most recently updated repositories.");
  return table(
    "github.repos",
    "GitHub repositories",
    [{ label: "Repository" }, { label: "Repo ID", id: true }, { label: "Visibility" }, { label: "Default branch" }, { label: "Last push" }],
    rows,
    notes,
    truncated,
    budget,
    [ctx.credential]
  );
}

async function vercelProjects(ctx: LookupContext, budget: Budget): Promise<LookupTable> {
  const api = "https://api.vercel.com";
  const user = ((await getJson(ctx, budget, `${api}/v2/user`)) as Obj)?.user as Obj | undefined;

  const scopes: Array<{ label: string; id: string; query: string }> = [
    { label: `${str(user?.username) || "Personal account"} (personal)`, id: str(user?.id), query: "" },
  ];
  const seenTeams = new Set<string>();
  let until = "";
  for (let page = 0; page < 5 && !budget.spent; page++) {
    const json = (await getJson(ctx, budget, `${api}/v2/teams?limit=100${until ? `&until=${until}` : ""}`)) as Obj;
    const teams = arr(json, "teams");
    let added = 0;
    for (const t of teams) {
      const id = str(t.id);
      if (!id || seenTeams.has(id)) continue;
      seenTeams.add(id);
      added++;
      scopes.push({ label: str(t.name) || str(t.slug), id, query: `teamId=${encodeURIComponent(id)}` });
    }
    const next = str((json?.pagination as Obj | undefined)?.next);
    if (!next || !added || teams.length < 100) break;
    until = encodeURIComponent(next);
  }

  const rows: string[][] = [];
  const seenProjects = new Set<string>();
  let truncated = false;
  for (const scope of scopes) {
    let from = "";
    for (let page = 0; page < 5; page++) {
      if (budget.spent) {
        truncated = true;
        break;
      }
      const q = [`limit=100`, scope.query, from ? `from=${from}` : ""].filter(Boolean).join("&");
      const json = (await getJson(ctx, budget, `${api}/v10/projects?${q}`)) as Obj;
      const projects = Array.isArray(json) ? arr(json) : arr(json, "projects");
      let added = 0;
      for (const p of projects) {
        const id = str(p.id);
        if (!id || seenProjects.has(id)) continue;
        seenProjects.add(id);
        added++;
        const link = (p.link ?? {}) as Obj;
        const repo = link.org && link.repo ? `${str(link.org)}/${str(link.repo)}` : str(link.repo);
        rows.push([scope.label, scope.id, str(p.name), id, str(p.framework) || "Other", repo]);
      }
      const next = Array.isArray(json) ? "" : str((json?.pagination as Obj | undefined)?.next);
      if (!next || !added || projects.length < 100) break;
      from = encodeURIComponent(next);
    }
  }

  const notes = ["Only names and IDs are read from each project; environment variable values are dropped before anything is shown."];
  if (truncated) notes.unshift("Stopped early to stay inside Vercel's rate limit. Some projects may be missing; run it again in a minute.");
  return table(
    "vercel.projects",
    "Vercel teams and projects",
    [
      { label: "Account or team" },
      { label: "Team ID", id: true },
      { label: "Project" },
      { label: "Project ID", id: true },
      { label: "Framework" },
      { label: "Git repository" },
    ],
    rows,
    notes,
    truncated,
    budget,
    [ctx.credential]
  );
}

async function systemeTags(ctx: LookupContext, budget: Budget): Promise<LookupTable> {
  const rows: string[][] = [];
  const seen = new Set<string>();
  let after = "";
  let truncated = false;
  for (let page = 0; page < 20; page++) {
    if (budget.spent) {
      truncated = true;
      break;
    }
    const json = (await getJson(
      ctx,
      budget,
      `https://api.systeme.io/api/tags?limit=100${after ? `&startingAfter=${encodeURIComponent(after)}` : ""}`
    )) as Obj;
    const items = Array.isArray(json) ? arr(json) : arr(json, "items");
    let added = 0;
    for (const t of items) {
      const id = str(t.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      added++;
      rows.push([str(t.name), id]);
    }
    const hasMore = !Array.isArray(json) && json?.hasMore === true;
    if (!hasMore || !added) break;
    after = str(items[items.length - 1]?.id);
    if (page === 19) truncated = true;
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  return table(
    "systeme.tags",
    "systeme.io tags",
    [{ label: "Tag" }, { label: "Tag ID", id: true }],
    rows,
    truncated ? ["Showing the first 2,000 tags."] : [],
    truncated,
    budget,
    [ctx.credential]
  );
}

async function supabaseTables(ctx: LookupContext, budget: Budget): Promise<LookupTable> {
  const target = safeOrigin(ctx.baseUrl);
  if (!target.origin) throw new LookupError(target.problem ?? "No project URL saved.");
  let json: Obj;
  try {
    json = (await getJson(ctx, budget, `${target.origin}/rest/v1/`)) as Obj;
  } catch (e) {
    if (e instanceof LookupError && /\((401|403)\)/.test(e.message)) {
      throw new LookupError(
        "This key can't read the table list. Supabase only gives it to a service role or secret key; anon and publishable keys are refused."
      );
    }
    throw e;
  }
  const defs = (json?.definitions ?? {}) as Record<string, Obj>;
  const rows: string[][] = [];
  for (const [name, def] of Object.entries(defs)) {
    const cols = Object.keys((def?.properties ?? {}) as Obj);
    rows.push([name, "Table or view", String(cols.length), cols.join(", ")]);
  }
  const paths = Object.keys((json?.paths ?? {}) as Obj).filter((p) => p.startsWith("/rpc/"));
  for (const p of paths) rows.push([p.slice(5), "Function", "", ""]);
  rows.sort((a, b) => (a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1].localeCompare(b[1])));
  return table(
    "supabase.tables",
    "Supabase tables and columns",
    [{ label: "Name" }, { label: "Kind" }, { label: "Columns" }, { label: "Column names" }],
    rows,
    ["Only schemas the project exposes through its API are listed (usually public)."],
    false,
    budget,
    [ctx.credential]
  );
}

async function postgresTables(ctx: LookupContext, budget: Budget): Promise<LookupTable> {
  budget.requests++;
  const r = await postgresSchema(ctx.credential);
  const notes = [
    "Read over a read-only connection. Only the structure is read, never any rows.",
    "Only tables the connection's user has access to are listed.",
  ];
  if (r.truncated) notes.unshift("Showing the first 2,000 tables and views.");
  return table(
    "postgres.schema",
    "Database tables and columns",
    [{ label: "Schema" }, { label: "Name" }, { label: "Kind" }, { label: "Columns" }, { label: "Column names and types" }],
    r.rows,
    notes,
    r.truncated,
    budget,
    [ctx.credential]
  );
}

const RUNNERS: Record<string, (ctx: LookupContext, budget: Budget) => Promise<LookupTable>> = {
  "postgres.schema": postgresTables,
  "clickup.hierarchy": clickupHierarchy,
  "github.repos": githubRepos,
  "vercel.projects": vercelProjects,
  "systeme.tags": systemeTags,
  "supabase.tables": supabaseTables,
};

export async function runLookup(lookupId: string, ctx: LookupContext): Promise<LookupTable> {
  const found = findLookup(lookupId);
  const run = RUNNERS[lookupId];
  if (!found || !run) throw new LookupError("Unknown lookup.");
  if (found.type !== ctx.type) throw new LookupError("That lookup isn't available for this kind of integration.");
  if (!ctx.credential) throw new LookupError("No credential is stored for this entry.");
  // ClickUp's lowest plans allow 100 requests a minute per token; stay
  // well under it and under the 60-second function limit.
  const budget = new Budget(85, Date.now() + 45_000);
  return run(ctx, budget);
}

// ---- The explorer ----

const MAX_BYTES = 1_000_000;
const MAX_SHOWN = 200_000;

export function explorerUrl(ctx: LookupContext, rawPath: string): URL {
  const target = explorerTarget(ctx.type, ctx.baseUrl);
  if (!target.origin) throw new LookupError(target.problem ?? "There is nowhere to send requests for this integration.");
  const path = (rawPath ?? "").trim();
  if (!path.startsWith("/") || path.startsWith("//")) throw new LookupError("Enter a path that starts with a single /, for example " + target.example);
  if (path.length > 500) throw new LookupError("That path is too long.");
  if (/[\s\\]/.test(path) || /[\u0000-\u001f]/.test(path)) throw new LookupError("Paths can't contain spaces or backslashes.");
  let url: URL;
  try {
    url = new URL(path, target.origin);
  } catch {
    throw new LookupError("That isn't a valid path.");
  }
  if (url.origin !== target.origin) throw new LookupError("Requests can only go to " + target.origin + ".");
  const blocked = blockedReason(ctx.type, url);
  if (blocked) throw new LookupError(blocked);
  return url;
}

async function readCapped(res: Response): Promise<{ text: string; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { text: "", truncated: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > MAX_BYTES) {
      chunks.push(value.subarray(0, MAX_BYTES - size));
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return { text: new TextDecoder().decode(all), truncated };
}

export async function runExplore(ctx: LookupContext, rawPath: string): Promise<ExploreResult> {
  const shown = explorerUrl(ctx, rawPath);
  const res = await fetch(withQueryAuth(ctx, shown), {
    method: "GET",
    headers: authHeaders(ctx),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  const secrets = [ctx.credential];
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  const base: ExploreResult = {
    method: "GET",
    url: shown.toString(),
    status: res.status,
    contentType,
    body: "",
    truncated: false,
    hidden: 0,
  };

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get("location") ?? "";
    const r = redactText(loc, secrets);
    await res.body?.cancel().catch(() => {});
    return { ...base, redirectedTo: r.text, hidden: r.hidden, body: "The service answered with a redirect, which the explorer doesn't follow." };
  }

  const isText = /json|text|xml|javascript|yaml|csv/i.test(contentType) || contentType === "";
  if (!isText) {
    await res.body?.cancel().catch(() => {});
    return { ...base, body: `(${contentType || "binary"} response, not shown)` };
  }

  const { text, truncated } = await readCapped(res);
  if (truncated && /json/i.test(contentType)) {
    // Field-by-field hiding needs the whole document, so an oversized
    // JSON answer is not shown at all rather than shown half-checked.
    return {
      ...base,
      truncated: true,
      body: "The answer is over 1 MB, too large to check and show safely. Narrow the request, for example add ?limit=10 or ask for one item by its ID.",
    };
  }
  let body: string;
  let hidden = 0;
  let parsed: unknown = undefined;
  if (!truncated) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }
  if (parsed !== undefined) {
    const r = redactJson(parsed, secrets);
    body = JSON.stringify(r.value, null, 2);
    hidden = r.hidden;
  } else {
    const r = redactText(text, secrets);
    body = r.text;
    hidden = r.hidden;
  }
  let cut = truncated;
  if (body.length > MAX_SHOWN) {
    body = body.slice(0, MAX_SHOWN);
    cut = true;
  }
  return { ...base, body, hidden, truncated: cut };
}

// Server-only: the connector's tools, bound to one signed-in session.
// Uses the service role, with access limited by connector/access.ts to
// what the same person could reach in the vault.

import type { SupabaseClient } from "@supabase/supabase-js";
import backendMapData from "../backendMap.json";
import type { BackendMap } from "../backendMapRender";
import { prettyDate } from "../backendMapRender";
import { findLookup, lookupsFor } from "../lookups/catalog";
import { LookupError, runExplore, runLookup } from "../lookups/run";
import { DecryptError, contextFor, explorePathForLog, logUse } from "../lookups/service";
import { providerLabel } from "../integrations";
import { accessScope, listCredentials, loadUsable } from "./access";
import { diffMaps, systemsMapText, type SystemsMapData } from "../systemsMap";
import { loadMapData } from "../systemsMapData";
import { ToolError, type ToolDeps } from "./mcp";

function failure(e: unknown, provider: string): string {
  if (e instanceof LookupError || e instanceof DecryptError) return e.message;
  const msg = e instanceof Error ? e.message : "";
  if (/timed? ?out|abort/i.test(msg)) return `${provider} didn't answer within 15 seconds.`;
  return `Couldn't reach ${provider}.`;
}

export function toolDeps(db: SupabaseClient, user: { id: string; email: string }, emailFor: (id: string) => Promise<string | null>): ToolDeps {
  const notYours = "No credential with that id that you can use. Call list_credentials to see yours.";
  return {
    listCredentials: (filter) => listCredentials(db, user.id, emailFor, filter),

    async runLookup(credentialId, lookupId) {
      const row = await loadUsable(db, user.id, credentialId);
      if (!row) throw new ToolError(notYours);
      const found = findLookup(lookupId);
      if (!found || found.type !== row.integration_type) {
        const available = lookupsFor(row.integration_type).map((l) => l.id);
        throw new ToolError(
          `${lookupId} doesn't work with ${providerLabel(row)} credentials. ${available.length ? `Use ${available.join(" or ")}.` : "Use explore_api instead."}`
        );
      }
      let ctx;
      try {
        ctx = contextFor(row);
      } catch (e) {
        throw new ToolError(failure(e, providerLabel(row)));
      }
      try {
        const t = await runLookup(lookupId, ctx);
        await logUse(db, row.id, user, "lookup_run", `Lookup "${found.info.label}" by ${user.email} via Claude: ${t.rows.length} rows${t.truncated ? " (partial)" : ""}.`);
        return t;
      } catch (e) {
        const msg = failure(e, ctx.providerName);
        await logUse(db, row.id, user, "lookup_run", `Lookup "${found.info.label}" by ${user.email} via Claude failed: ${msg}`);
        throw new ToolError(msg);
      }
    },

    async explore(credentialId, path) {
      const row = await loadUsable(db, user.id, credentialId);
      if (!row) throw new ToolError(notYours);
      let ctx;
      try {
        ctx = contextFor(row);
      } catch (e) {
        throw new ToolError(failure(e, providerLabel(row)));
      }
      try {
        const r = await runExplore(ctx, path);
        await logUse(db, row.id, user, "api_explored", `GET ${explorePathForLog(path)} by ${user.email} via Claude: ${r.status}.`);
        return r;
      } catch (e) {
        // A refused path never reached the service: nothing to log.
        if (e instanceof LookupError) throw new ToolError(e.message);
        const msg = failure(e, ctx.providerName);
        await logUse(db, row.id, user, "api_explored", `GET ${explorePathForLog(path)} by ${user.email} via Claude failed: ${msg}`);
        throw new ToolError(msg);
      }
    },

    backendMap: () => backendMapText(backendMapData as unknown as BackendMap),

    async systemsMap(client) {
      const scope = await accessScope(db, user.id);
      let owners: string[];
      if (scope.all) {
        const [{ data: c }, { data: d }, { data: s }] = await Promise.all([
          db.from("integrations").select("workspace_owner_id"),
          db.from("domains").select("workspace_owner_id"),
          db.from("licensed_sites_admin").select("owner_id"),
        ]);
        owners = Array.from(
          new Set([
            user.id,
            ...((c as Array<{ workspace_owner_id: string }> | null) ?? []).map((r) => r.workspace_owner_id),
            ...((d as Array<{ workspace_owner_id: string }> | null) ?? []).map((r) => r.workspace_owner_id),
            ...((s as Array<{ owner_id: string | null }> | null) ?? []).map((r) => r.owner_id).filter((v): v is string => Boolean(v)),
          ])
        );
      } else {
        owners = Array.from(scope.owners);
      }
      const list = await Promise.all(
        owners.map(async (id) => ({ id, email: id === user.id ? user.email : (await emailFor(id)) ?? "unknown workspace" }))
      );
      list.sort((a, b) => a.email.localeCompare(b.email));
      const listing = (ws: typeof list) => ws.map((w) => `- ${w.email}`).join("\n");

      const want = client?.toLowerCase();
      let matches = want ? list.filter((w) => w.email.toLowerCase().includes(want)) : list;
      if (want && !matches.length) {
        // Not an email: try a system's name.
        const ids = list.map((w) => w.id);
        const like = `%${want.replace(/[%_\\]/g, "")}%`;
        const [{ data: c }, { data: d }] = await Promise.all([
          db.from("integrations").select("workspace_owner_id").in("workspace_owner_id", ids).ilike("associated_system", like),
          db.from("domains").select("workspace_owner_id").in("workspace_owner_id", ids).ilike("associated_system", like),
        ]);
        const hit = new Set([...((c as Array<{ workspace_owner_id: string }> | null) ?? []), ...((d as Array<{ workspace_owner_id: string }> | null) ?? [])].map((r) => r.workspace_owner_id));
        matches = list.filter((w) => hit.has(w.id));
      }
      if (!matches.length) throw new ToolError(`No workspace you can see matches "${client}". Workspaces you can see:\n${listing(list)}`);
      if (matches.length > 1) {
        return `${want ? `${matches.length} workspaces match "${client}"` : `You can see ${matches.length} workspaces`}. Call get_systems_map again with client set to one of:\n${listing(matches)}`;
      }

      const w = matches[0];
      const data = await loadMapData(db, w, db);
      let text = systemsMapText(data);
      const { data: last } = await db
        .from("systems_map_snapshots")
        .select("created_at, kind, label, data")
        .eq("workspace_owner_id", w.id)
        .not("data", "is", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const prev = last as { created_at: string; kind: string; label: string | null; data: SystemsMapData } | null;
      if (prev?.data) {
        const diff = diffMaps(prev.data, data);
        const when = prettyDate(prev.created_at.slice(0, 10));
        const lines = [...diff.added.map((t) => `  + ${t}`), ...diff.removed.map((t) => `  - ${t}`), ...diff.changed.map((t) => `  ~ ${t}`)];
        text += `\n\nSince the last saved snapshot (${prev.label ?? prev.kind}, ${when}): ${lines.length ? `\n${lines.join("\n")}` : "no changes."}`;
      } else {
        text += "\n\nNo snapshot has been saved for this workspace yet.";
      }
      return text;
    },
  };
}

export function backendMapText(map: BackendMap): string {
  const out: string[] = [
    `# ${map.meta.title}`,
    map.meta.summary,
    `Checked against the code (main, commit ${map.meta.commit}) and the live Vercel and Supabase settings on ${prettyDate(map.meta.checkedOn)}.`,
    "",
    "## Parts",
  ];
  const zoneOf = (n: { x: number; y: number }) =>
    map.zones.find((z) => n.x >= z.x && n.y >= z.y && n.x < z.x + z.w && n.y < z.y + z.h)?.title;
  for (const n of map.nodes) {
    const zone = zoneOf(n);
    out.push(`- ${n.title}${zone ? ` [${zone}]` : ""}: ${n.text}`);
  }
  out.push("", "## Connections");
  const name = (id: string) => map.nodes.find((n) => n.id === id)?.title ?? map.zones.find((z) => z.id === id)?.title ?? id;
  for (const e of map.edges) out.push(`- ${name(e.from)} → ${name(e.to)}${e.label ? `: ${e.label}` : ""}${e.dashed ? " (scheduled)" : ""}`);
  if (map.notes?.items?.length) {
    out.push("", `## ${map.notes.title}`);
    for (const n of map.notes.items) out.push(`- ${n.title} ${n.text}`);
  }
  out.push("", "## API routes (path | who can call it | reads and writes | calls out to)");
  for (const r of map.routes) out.push(`- /api/${r.path} | ${r.who} | ${r.uses} | ${r.callsOut || "—"}`);
  out.push("", "## Settings (names only; values are never shown)");
  for (const s of map.settings) out.push(`- ${s.name}: ${s.what} [${s.state}]`);
  return out.join("\n");
}

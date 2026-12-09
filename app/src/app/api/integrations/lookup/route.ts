import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getUserRole, canAccessAdmin } from "@/lib/admin";
import { findLookup } from "@/lib/lookups/catalog";
import { LookupError, runExplore, runLookup } from "@/lib/lookups/run";
import { DecryptError, INTEGRATION_COLUMNS, contextFor, explorePathForLog, logUse, type IntegrationRow } from "@/lib/lookups/service";

// Lookups: answer "what are the IDs?" questions with a key that is
// already in the vault, so nobody runs API calls in a terminal or
// pastes a key into a chat.
//
// POST { id, lookup: "clickup.hierarchy" }   ready-made lookup
// POST { id, explore: "/api/v2/team" }       one read-only GET
//
// Who: super admins and technical admins only (the env-var role), AND
// the row must come back through RLS, which for a technical admin means
// a live grant from that client. Owners and people with a vault share
// can reveal their own keys but don't get this tool.
//
// The key is decrypted in memory, used for GET requests to that
// provider only, and never returned. Answers are passed through
// lib/lookups/redact.ts. Every run is written to integration_events,
// including failures, because it is a use of the key. The Claude
// connector (/api/mcp) runs the same code.

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!canAccessAdmin(getUserRole(user.email))) {
    return NextResponse.json({ error: "Only super admins and technical admins can run lookups." }, { status: 403 });
  }

  const body = (await req.json().catch(() => null)) as { id?: unknown; lookup?: unknown; explore?: unknown } | null;
  const lookupId = typeof body?.lookup === "string" ? body.lookup : null;
  const explorePath = typeof body?.explore === "string" ? body.explore : null;
  if (!body || typeof body.id !== "string" || (!lookupId && explorePath === null)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const { data, error } = await supabase.from("integrations").select(INTEGRATION_COLUMNS).eq("id", body.id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "not_found_or_forbidden" }, { status: 404 });
  const row = data as IntegrationRow;

  const found = lookupId ? findLookup(lookupId) : null;
  if (lookupId && (!found || found.type !== row.integration_type)) {
    return NextResponse.json({ error: "That lookup isn't available for this integration." }, { status: 400 });
  }

  let ctx;
  try {
    ctx = contextFor(row);
  } catch (e) {
    return NextResponse.json({ error: e instanceof DecryptError ? e.message : "Couldn't read the credential." }, { status: 500 });
  }

  const actor = { id: user.id, email: user.email ?? "unknown" };

  if (lookupId && found) {
    try {
      const result = await runLookup(lookupId, ctx);
      await logUse(supabase, row.id, actor, "lookup_run", `Lookup "${found.info.label}" by ${actor.email}: ${result.rows.length} rows${result.truncated ? " (partial)" : ""}.`);
      return NextResponse.json({ ok: true, table: result });
    } catch (e) {
      const message = e instanceof LookupError ? e.message : timeoutOrGeneric(e, ctx.providerName);
      await logUse(supabase, row.id, actor, "lookup_run", `Lookup "${found.info.label}" by ${actor.email} failed: ${message}`);
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  const loggedPath = explorePathForLog(explorePath ?? "");
  try {
    const result = await runExplore(ctx, explorePath ?? "");
    await logUse(supabase, row.id, actor, "api_explored", `GET ${loggedPath} by ${actor.email}: ${result.status}.`);
    return NextResponse.json({ ok: true, response: result });
  } catch (e) {
    if (e instanceof LookupError) {
      // Refused before anything was sent: nothing to log.
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    const message = timeoutOrGeneric(e, ctx.providerName);
    await logUse(supabase, row.id, actor, "api_explored", `GET ${loggedPath} by ${actor.email} failed: ${message}`);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

function timeoutOrGeneric(e: unknown, provider: string): string {
  const msg = e instanceof Error ? e.message : "";
  if (/timed? ?out|abort/i.test(msg)) return `${provider} didn't answer within 15 seconds.`;
  return `Couldn't reach ${provider}.`;
}

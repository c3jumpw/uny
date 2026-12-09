import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { decryptCredential } from "@/lib/crypto";
import { getUserRole, canAccessAdmin } from "@/lib/admin";
import { providerLabel, type AuthScheme, type IntegrationType } from "@/lib/integrations";
import { findLookup } from "@/lib/lookups/catalog";
import { LookupError, runExplore, runLookup, type LookupContext } from "@/lib/lookups/run";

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
// including failures, because it is a use of the key.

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

  const { data, error } = await supabase
    .from("integrations")
    .select(
      "id, name, integration_type, custom_provider_name, base_url, auth_scheme, auth_param_name, credential_ciphertext, credential_iv, credential_tag"
    )
    .eq("id", body.id)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "not_found_or_forbidden" }, { status: 404 });

  const row = data as {
    id: string;
    name: string;
    integration_type: IntegrationType;
    custom_provider_name: string | null;
    base_url: string | null;
    auth_scheme: AuthScheme | null;
    auth_param_name: string | null;
    credential_ciphertext: string | null;
    credential_iv: string | null;
    credential_tag: string | null;
  };

  if (lookupId) {
    const found = findLookup(lookupId);
    if (!found || found.type !== row.integration_type) {
      return NextResponse.json({ error: "That lookup isn't available for this integration." }, { status: 400 });
    }
  }

  let credential: string | null = null;
  if (row.credential_ciphertext && row.credential_iv && row.credential_tag) {
    try {
      credential = decryptCredential({
        ciphertext: row.credential_ciphertext,
        iv: row.credential_iv,
        tag: row.credential_tag,
      });
    } catch {
      return NextResponse.json(
        { error: "This credential could not be decrypted. Re-enter it on the card to fix it." },
        { status: 500 }
      );
    }
  }

  const ctx: LookupContext = {
    type: row.integration_type,
    credential,
    baseUrl: row.base_url,
    authScheme: row.auth_scheme ?? "bearer",
    authParamName: row.auth_param_name,
    providerName: providerLabel(row),
  };

  const actor = user.email ?? "unknown";
  async function log(eventType: string, detail: string) {
    const { error: logError } = await supabase.from("integration_events").insert({
      integration_id: row.id,
      actor_user_id: user!.id,
      actor_email: actor,
      event_type: eventType,
      detail,
    });
    if (logError) console.error("[lookup] audit log write failed", logError);
  }

  if (lookupId) {
    const label = findLookup(lookupId)?.info.label ?? lookupId;
    try {
      const result = await runLookup(lookupId, ctx);
      await log(
        "lookup_run",
        `Lookup "${label}" by ${actor}: ${result.rows.length} rows${result.truncated ? " (partial)" : ""}.`
      );
      return NextResponse.json({ ok: true, table: result });
    } catch (e) {
      const message = e instanceof LookupError ? e.message : timeoutOrGeneric(e, ctx.providerName);
      await log("lookup_run", `Lookup "${label}" by ${actor} failed: ${message}`);
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  // Explorer. The path is logged without its query string.
  const loggedPath = (() => {
    const p = (explorePath ?? "").trim();
    const q = p.indexOf("?");
    return (q >= 0 ? p.slice(0, q) + " (with a query)" : p).slice(0, 200);
  })();
  try {
    const result = await runExplore(ctx, explorePath ?? "");
    await log("api_explored", `GET ${loggedPath} by ${actor}: ${result.status}.`);
    return NextResponse.json({ ok: true, response: result });
  } catch (e) {
    if (e instanceof LookupError) {
      // Refused before anything was sent: nothing to log.
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    const message = timeoutOrGeneric(e, ctx.providerName);
    await log("api_explored", `GET ${loggedPath} by ${actor} failed: ${message}`);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

function timeoutOrGeneric(e: unknown, provider: string): string {
  const msg = e instanceof Error ? e.message : "";
  if (/timed? ?out|abort/i.test(msg)) return `${provider} didn't answer within 15 seconds.`;
  return `Couldn't reach ${provider}.`;
}

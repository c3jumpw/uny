// Checks an OAuth authorization request (the link Claude sends people to
// on /connect/claude). Used to render the approve screen and again when
// the person presses Approve or Deny, so nothing on the page is trusted.
//
// Following RFC 6749 §4.1.2.1: if the client or redirect URI is wrong,
// show an error and never redirect; other problems go back to Claude as
// an error on the redirect URI.

import type { SupabaseClient } from "@supabase/supabase-js";
import { SCOPE, redirectMatches, redirectWith, sameResource, isLoopback, isCimdClientId } from "./oauth";
import { findClient, type Client } from "./store";

export const AUTHORIZE_PARAMS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
] as const;

export type AuthorizeParams = Partial<Record<(typeof AUTHORIZE_PARAMS)[number], string>>;

export function pickParams(src: Record<string, string | string[] | undefined> | FormData): AuthorizeParams {
  const out: AuthorizeParams = {};
  for (const k of AUTHORIZE_PARAMS) {
    const v = src instanceof FormData ? src.get(k) : src[k];
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s === "string" && s.length <= 2000) out[k] = s;
  }
  return out;
}

export type Checked =
  | { kind: "ok"; client: Client; redirectUri: string; challenge: string; scope: string; resource: string | null; loopback: boolean }
  | { kind: "show"; message: string }
  | { kind: "redirect"; url: string };

export async function checkAuthorize(db: SupabaseClient, p: AuthorizeParams, origin: string, fetcher?: typeof fetch): Promise<Checked> {
  if (!p.client_id) return { kind: "show", message: "The link is missing its client_id. Start connecting again from Claude." };
  const client = await findClient(db, p.client_id, fetcher);
  if (!client) {
    if (isCimdClientId(p.client_id)) {
      return {
        kind: "show",
        message:
          "UnyBase couldn't check Claude's published identity just now. Try Connect again in a minute. If it keeps happening, remove the UnyBase connector in Claude and add it again, choosing “Register automatically” under the OAuth client setting.",
      };
    }
    return { kind: "show", message: "UnyBase doesn't recognise the app asking to connect. Only Claude can connect here; start again from Claude's connector settings." };
  }
  if (!p.redirect_uri || !redirectMatches(client.redirect_uris, p.redirect_uri)) {
    return { kind: "show", message: "The return address in this link doesn't belong to Claude, so UnyBase won't continue." };
  }
  const back = (error: string, description: string): Checked => ({
    kind: "redirect",
    url: redirectWith(p.redirect_uri!, { error, error_description: description, state: p.state, iss: origin }),
  });
  if (p.response_type !== "code") return back("unsupported_response_type", "Only response_type=code is supported.");
  if (!p.code_challenge || p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) {
    return back("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }
  if (!sameResource(p.resource, origin)) return back("invalid_target", "This server only issues tokens for its /api/mcp resource.");
  const scopes = (p.scope ?? "").split(/\s+/).filter(Boolean);
  if (scopes.some((s) => s !== SCOPE && s !== "offline_access")) return back("invalid_scope", `Supported scopes: ${SCOPE}, offline_access.`);
  return {
    kind: "ok",
    client,
    redirectUri: p.redirect_uri,
    challenge: p.code_challenge,
    scope: SCOPE,
    resource: p.resource ?? null,
    loopback: isLoopback(p.redirect_uri),
  };
}

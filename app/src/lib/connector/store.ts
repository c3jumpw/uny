// UnyBase connector for Claude: clients, codes and sessions in the
// database (service role only; see the phase 16 migration). Tokens are
// stored as SHA-256 hashes. Refresh tokens rotate on every use, and a
// refresh token used twice ends the whole session, because that only
// happens when a copy of it is in someone else's hands.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ACCESS_TTL_SECONDS,
  CODE_TTL_SECONDS,
  REFRESH_TTL_SECONDS,
  SCOPE,
  hashToken,
  isAllowedRedirect,
  isCimdClientId,
  newToken,
  pkceMatches,
  redirectMatches,
} from "./oauth";

export type Client = { client_id: string; client_name: string | null; redirect_uris: string[]; kind: "dcr" | "cimd" };

export type Session = {
  id: string;
  client_id: string;
  client_name: string | null;
  user_id: string;
  user_email: string;
  scope: string | null;
  access_expires_at: string;
  refresh_expires_at: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

export class OAuthError extends Error {
  constructor(
    readonly code: "invalid_request" | "invalid_client" | "invalid_grant" | "unauthorized_client" | "invalid_client_metadata" | "invalid_redirect_uri" | "server_error",
    message: string
  ) {
    super(message);
  }
}

const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();

// ---- Clients ----

export async function registerClient(
  db: SupabaseClient,
  body: { redirect_uris?: unknown; client_name?: unknown }
): Promise<Client> {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length) throw new OAuthError("invalid_redirect_uri", "redirect_uris is required.");
  if (uris.length > 5) throw new OAuthError("invalid_redirect_uri", "Too many redirect_uris.");
  const bad = uris.find((u) => !isAllowedRedirect(u));
  if (bad) {
    throw new OAuthError(
      "invalid_redirect_uri",
      "This server only accepts Claude as a client: redirect_uris must be Claude's callback (https://claude.ai/api/mcp/auth_callback) or a loopback /callback for Claude Code."
    );
  }
  const name = typeof body.client_name === "string" ? body.client_name.slice(0, 100) : null;
  const client: Client = { client_id: newToken("unyc_client_"), client_name: name, redirect_uris: uris, kind: "dcr" };
  const { error } = await db.from("connector_clients").insert(client);
  if (error) throw new OAuthError("server_error", "Couldn't save the client.");
  return client;
}

// Claude's Client ID Metadata Document: the client_id is an https URL on
// claude.ai or claude.com, and the document there lists the redirect
// URIs. Fetched once, checked, and cached as a client row.
export async function cimdClient(db: SupabaseClient, clientId: string, fetcher: typeof fetch = fetch): Promise<Client | null> {
  if (!isCimdClientId(clientId)) return null;
  const { data: cached } = await db.from("connector_clients").select("client_id, client_name, redirect_uris, kind").eq("client_id", clientId).maybeSingle();
  if (cached) return cached as Client;
  let doc: Record<string, unknown>;
  try {
    // Follow up to three redirects, but only within claude.ai / claude.com.
    let url = clientId;
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      res = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(5000), headers: { Accept: "application/json" } });
      if (res.status < 300 || res.status >= 400) break;
      const next = res.headers.get("location");
      if (!next) return null;
      url = new URL(next, url).toString();
      if (!isCimdClientId(url)) return null;
      res = null;
    }
    if (!res || !res.ok) return null;
    doc = (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (doc.client_id !== clientId) return null;
  const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u): u is string => typeof u === "string" && isAllowedRedirect(u)) : [];
  if (!uris.length) return null;
  const client: Client = {
    client_id: clientId,
    client_name: typeof doc.client_name === "string" ? doc.client_name.slice(0, 100) : "Claude",
    redirect_uris: uris,
    kind: "cimd",
  };
  await db.from("connector_clients").upsert(client);
  return client;
}

export async function findClient(db: SupabaseClient, clientId: string, fetcher?: typeof fetch): Promise<Client | null> {
  if (!clientId || clientId.length > 500) return null;
  if (isCimdClientId(clientId)) return cimdClient(db, clientId, fetcher);
  const { data } = await db.from("connector_clients").select("client_id, client_name, redirect_uris, kind").eq("client_id", clientId).maybeSingle();
  return (data as Client | null) ?? null;
}

// ---- Authorization codes ----

export async function createCode(
  db: SupabaseClient,
  a: { client: Client; userId: string; redirectUri: string; codeChallenge: string; scope: string | null; resource: string | null }
): Promise<string> {
  if (!redirectMatches(a.client.redirect_uris, a.redirectUri)) throw new OAuthError("invalid_request", "redirect_uri doesn't match.");
  const code = newToken("unyc_code_");
  const { error } = await db.from("connector_codes").insert({
    code_hash: hashToken(code),
    client_id: a.client.client_id,
    user_id: a.userId,
    redirect_uri: a.redirectUri,
    code_challenge: a.codeChallenge,
    scope: a.scope,
    resource: a.resource,
    expires_at: iso(CODE_TTL_SECONDS * 1000),
  });
  if (error) throw new OAuthError("server_error", "Couldn't create the code.");
  // Tidy away codes that expired more than a day ago.
  await db.from("connector_codes").delete().lt("expires_at", iso(-24 * 3600 * 1000));
  return code;
}

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

function tokenResponse(access: string, refresh: string, scope: string | null): TokenResponse {
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope: scope || SCOPE };
}

// The person's role is re-checked whenever tokens are issued; a caller
// passes a function that returns the current email if the user may
// still use the connector, or null if not.
export type StillAllowed = (userId: string) => Promise<string | null>;

export async function exchangeCode(
  db: SupabaseClient,
  a: { code: string; clientId: string; redirectUri: string; codeVerifier: string },
  stillAllowed: StillAllowed
): Promise<TokenResponse> {
  const { data } = await db
    .from("connector_codes")
    .update({ used_at: new Date().toISOString() })
    .eq("code_hash", hashToken(a.code))
    .is("used_at", null)
    .select("client_id, user_id, redirect_uri, code_challenge, scope, expires_at")
    .maybeSingle();
  const row = data as { client_id: string; user_id: string; redirect_uri: string; code_challenge: string; scope: string | null; expires_at: string } | null;
  if (!row) throw new OAuthError("invalid_grant", "The code is unknown or was already used.");
  if (Date.parse(row.expires_at) < Date.now()) throw new OAuthError("invalid_grant", "The code has expired.");
  if (row.client_id !== a.clientId) throw new OAuthError("invalid_grant", "The code was issued to another client.");
  if (row.redirect_uri !== a.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri doesn't match.");
  if (!pkceMatches(a.codeVerifier, row.code_challenge)) throw new OAuthError("invalid_grant", "PKCE check failed.");

  const email = await stillAllowed(row.user_id);
  if (!email) throw new OAuthError("invalid_grant", "This account can no longer use the UnyBase connector.");

  const { data: client } = await db.from("connector_clients").select("client_name").eq("client_id", row.client_id).maybeSingle();
  const access = newToken("unyc_at_");
  const refresh = newToken("unyc_rt_");
  const { error } = await db.from("connector_sessions").insert({
    client_id: row.client_id,
    client_name: (client as { client_name: string | null } | null)?.client_name ?? null,
    user_id: row.user_id,
    user_email: email,
    scope: row.scope || SCOPE,
    access_hash: hashToken(access),
    access_expires_at: iso(ACCESS_TTL_SECONDS * 1000),
    refresh_hash: hashToken(refresh),
    refresh_expires_at: iso(REFRESH_TTL_SECONDS * 1000),
  });
  if (error) throw new OAuthError("server_error", "Couldn't start the session.");
  return tokenResponse(access, refresh, row.scope);
}

export async function revokeSession(db: SupabaseClient, id: string, by: string, reason: string): Promise<void> {
  await db.from("connector_sessions").update({ revoked_at: new Date().toISOString(), revoked_by: by, revoked_reason: reason }).eq("id", id).is("revoked_at", null);
}

export async function refreshTokens(
  db: SupabaseClient,
  a: { refreshToken: string; clientId: string },
  stillAllowed: StillAllowed
): Promise<TokenResponse> {
  const hash = hashToken(a.refreshToken);
  const cols = "id, client_id, user_id, scope, refresh_hash, refresh_expires_at, revoked_at";
  const { data } = await db.from("connector_sessions").select(cols).eq("refresh_hash", hash).maybeSingle();
  const row = data as { id: string; client_id: string; user_id: string; scope: string | null; refresh_hash: string; refresh_expires_at: string; revoked_at: string | null } | null;

  if (!row) {
    // A refresh token that was already rotated away: someone else has a
    // copy. End the session it belonged to.
    const { data: reused } = await db.from("connector_sessions").select("id").eq("prev_refresh_hash", hash).maybeSingle();
    if (reused) await revokeSession(db, (reused as { id: string }).id, "system", "A refresh token was used twice.");
    throw new OAuthError("invalid_grant", "The refresh token is not valid.");
  }
  if (row.revoked_at) throw new OAuthError("invalid_grant", "This connection was disconnected.");
  if (row.client_id !== a.clientId) throw new OAuthError("invalid_grant", "The refresh token was issued to another client.");
  if (Date.parse(row.refresh_expires_at) < Date.now()) throw new OAuthError("invalid_grant", "The connection expired. Connect again from Claude.");

  const email = await stillAllowed(row.user_id);
  if (!email) {
    await revokeSession(db, row.id, "system", "The account is no longer a super admin or technical admin.");
    throw new OAuthError("invalid_grant", "This account can no longer use the UnyBase connector.");
  }

  const access = newToken("unyc_at_");
  const refresh = newToken("unyc_rt_");
  const { data: updated } = await db
    .from("connector_sessions")
    .update({
      user_email: email,
      access_hash: hashToken(access),
      access_expires_at: iso(ACCESS_TTL_SECONDS * 1000),
      refresh_hash: hashToken(refresh),
      prev_refresh_hash: hash,
      refresh_expires_at: iso(REFRESH_TTL_SECONDS * 1000),
    })
    .eq("id", row.id)
    .eq("refresh_hash", hash)
    .is("revoked_at", null)
    .select("id")
    .maybeSingle();
  if (!updated) throw new OAuthError("invalid_grant", "The refresh token was just used. Try again.");
  return tokenResponse(access, refresh, row.scope);
}

export async function revokeByToken(db: SupabaseClient, token: string): Promise<void> {
  const hash = hashToken(token);
  for (const col of ["access_hash", "refresh_hash"]) {
    const { data } = await db.from("connector_sessions").select("id").eq(col, hash).maybeSingle();
    if (data) {
      await revokeSession(db, (data as { id: string }).id, "claude", "Revoked by the client.");
      return;
    }
  }
}

// ---- Using an access token ----

export async function sessionForAccessToken(db: SupabaseClient, token: string): Promise<Session | null> {
  if (!token.startsWith("unyc_at_")) return null;
  const { data } = await db
    .from("connector_sessions")
    .select("id, client_id, client_name, user_id, user_email, scope, access_expires_at, refresh_expires_at, created_at, last_used_at, revoked_at")
    .eq("access_hash", hashToken(token))
    .maybeSingle();
  const s = data as Session | null;
  if (!s || s.revoked_at || Date.parse(s.access_expires_at) < Date.now()) return null;
  if (!s.last_used_at || Date.now() - Date.parse(s.last_used_at) > 60_000) {
    await db.from("connector_sessions").update({ last_used_at: new Date().toISOString() }).eq("id", s.id);
  }
  return s;
}

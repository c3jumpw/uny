// UnyBase connector for Claude: the OAuth pieces that don't touch the
// database. UnyBase is its own small OAuth 2.1 authorization server for
// one resource, /api/mcp, and one kind of client, Claude.
//
// Claude finds everything from the 401 on /api/mcp: protected resource
// metadata (RFC 9728) → authorization server metadata (RFC 8414) → it
// identifies itself with its published Client ID Metadata Document, or
// registers with Dynamic Client Registration (RFC 7591) → the person
// signs in and approves on /connect/claude → code + PKCE (S256) →
// tokens, refreshed with rotating refresh tokens.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SCOPE = "lookups";
export const ACCESS_TTL_SECONDS = 60 * 60; // 1 hour
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days, renewed on every refresh
export const CODE_TTL_SECONDS = 10 * 60;

export const MCP_PATH = "/api/mcp";
export const CONSENT_PATH = "/connect/claude";

// Where Claude's hosted apps send people back after sign-in.
export const CLAUDE_CALLBACKS = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];

// Claude identifies itself with a Client ID Metadata Document hosted by
// Anthropic. Only documents on these hosts are fetched or trusted.
export const CIMD_HOSTS = ["claude.ai", "claude.com"];

export function originFromHeaders(h: Headers): string {
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0].trim();
  const proto = (h.get("x-forwarded-proto") ?? "https").split(",")[0].trim();
  return `${proto === "http" && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https"}://${host}`;
}

export function resourceUrl(origin: string): string {
  return origin + MCP_PATH;
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: resourceUrl(origin),
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "UnyBase",
    resource_documentation: `${origin}/admin/connector`,
  };
}

export function authServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: origin + CONSENT_PATH,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE, "offline_access"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${origin}/admin/connector`,
  };
}

export function wwwAuthenticate(origin: string, error?: "invalid_token" | "insufficient_scope"): string {
  const parts = [`resource_metadata="${origin}/.well-known/oauth-protected-resource${MCP_PATH}"`, `scope="${SCOPE}"`];
  if (error) parts.push(`error="${error}"`);
  return `Bearer ${parts.join(", ")}`;
}

// ---- Tokens ----

export function newToken(prefix: "unyc_at_" | "unyc_rt_" | "unyc_code_" | "unyc_client_"): string {
  return prefix + randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(pkceChallenge(verifier));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- Redirect URIs ----

// Claude's hosted apps use one fixed callback; Claude Code uses a
// loopback redirect on a port that changes every session (RFC 8252), so
// loopback URIs match with the port ignored.
export function isLoopback(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1") && u.pathname === "/callback";
  } catch {
    return false;
  }
}

export function isAllowedRedirect(uri: string): boolean {
  return CLAUDE_CALLBACKS.includes(uri) || isLoopback(uri);
}

export function redirectMatches(registered: string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  if (!isLoopback(requested)) return false;
  const r = new URL(requested);
  return registered.some((reg) => {
    if (!isLoopback(reg)) return false;
    const g = new URL(reg);
    return g.hostname === r.hostname && g.pathname === r.pathname;
  });
}

export function isCimdClientId(clientId: string): boolean {
  try {
    const u = new URL(clientId);
    return u.protocol === "https:" && CIMD_HOSTS.includes(u.hostname) && u.pathname.length > 1 && !u.username && !u.password && !u.hash;
  } catch {
    return false;
  }
}

export function sameResource(requested: string | null | undefined, origin: string): boolean {
  if (!requested) return true;
  const want = resourceUrl(origin);
  return requested === want || requested === want + "/";
}

export function redirectWith(uri: string, params: Record<string, string | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") u.searchParams.set(k, v);
  return u.toString();
}

import { NextRequest, NextResponse } from "next/server";
import { serviceClient, hasServiceRole, emailForUser } from "@/lib/supabase/service";
import { OAuthError, exchangeCode, refreshTokens } from "@/lib/connector/store";
import { isConnectorUser } from "@/lib/connector/access";

// OAuth token endpoint for the UnyBase connector: authorization_code
// (with PKCE) and refresh_token (rotating). Public clients only, so
// there is no client secret; PKCE and the one-time code carry the proof.

const noStore = { "Cache-Control": "no-store", Pragma: "no-cache" };

async function stillAllowed(userId: string): Promise<string | null> {
  const email = await emailForUser(userId);
  return email && isConnectorUser(email) ? email : null;
}

async function readParams(req: NextRequest): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  if (type.includes("application/json")) {
    const j = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(j)) if (typeof v === "string") out[k] = v;
    return out;
  }
  const form = new URLSearchParams(await req.text());
  for (const [k, v] of form) out[k] = v;
  // A client that authenticates with HTTP Basic still identifies itself.
  const basic = req.headers.get("authorization")?.match(/^Basic\s+(.+)$/i)?.[1];
  if (basic && !out.client_id) {
    try {
      out.client_id = decodeURIComponent(Buffer.from(basic, "base64").toString("utf8").split(":")[0]);
    } catch {
      // ignore
    }
  }
  return out;
}

export async function POST(req: NextRequest) {
  if (!hasServiceRole()) return NextResponse.json({ error: "server_error" }, { status: 503, headers: noStore });
  const p = await readParams(req);
  const db = serviceClient();
  try {
    if (p.grant_type === "authorization_code") {
      if (!p.code || !p.client_id || !p.redirect_uri || !p.code_verifier) {
        throw new OAuthError("invalid_request", "code, client_id, redirect_uri and code_verifier are required.");
      }
      const t = await exchangeCode(db, { code: p.code, clientId: p.client_id, redirectUri: p.redirect_uri, codeVerifier: p.code_verifier }, stillAllowed);
      return NextResponse.json(t, { headers: noStore });
    }
    if (p.grant_type === "refresh_token") {
      if (!p.refresh_token || !p.client_id) throw new OAuthError("invalid_request", "refresh_token and client_id are required.");
      const t = await refreshTokens(db, { refreshToken: p.refresh_token, clientId: p.client_id }, stillAllowed);
      return NextResponse.json(t, { headers: noStore });
    }
    return NextResponse.json({ error: "unsupported_grant_type" }, { status: 400, headers: noStore });
  } catch (e) {
    const code = e instanceof OAuthError ? e.code : "server_error";
    if (!(e instanceof OAuthError)) console.error("[oauth/token]", e);
    const status = code === "server_error" ? 500 : code === "invalid_client" ? 401 : 400;
    return NextResponse.json({ error: code, error_description: e instanceof Error ? e.message : undefined }, { status, headers: noStore });
  }
}

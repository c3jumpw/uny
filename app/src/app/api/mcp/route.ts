import { NextRequest, NextResponse } from "next/server";
import { serviceClient, hasServiceRole, emailForUser } from "@/lib/supabase/service";
import { originFromHeaders, wwwAuthenticate } from "@/lib/connector/oauth";
import { sessionForAccessToken } from "@/lib/connector/store";
import { isConnectorUser } from "@/lib/connector/access";
import { handleMcp } from "@/lib/connector/mcp";
import { toolDeps } from "@/lib/connector/tools";

// The UnyBase connector for Claude (MCP, Streamable HTTP, stateless).
// Every request needs a connector access token from the OAuth flow on
// /connect/claude; without one the 401 tells Claude where to sign in.
// Tools only read. See src/lib/connector/.

export const maxDuration = 60;

const ALLOWED_ORIGINS = ["https://claude.ai", "https://claude.com"];

function unauthorized(origin: string, error?: "invalid_token") {
  return NextResponse.json(
    { error: error ?? "unauthorized", error_description: "Connect UnyBase from Claude to get a token." },
    { status: 401, headers: { "WWW-Authenticate": wwwAuthenticate(origin, error) } }
  );
}

export async function POST(req: NextRequest) {
  const origin = originFromHeaders(req.headers);
  const browserOrigin = req.headers.get("origin");
  if (browserOrigin && browserOrigin !== origin && !ALLOWED_ORIGINS.includes(browserOrigin)) {
    return NextResponse.json({ jsonrpc: "2.0", error: { code: -32600, message: "Origin not allowed" } }, { status: 403 });
  }

  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return unauthorized(origin);
  if (!hasServiceRole()) return NextResponse.json({ error: "server_error" }, { status: 503 });

  const db = serviceClient();
  const session = await sessionForAccessToken(db, token);
  if (!session) return unauthorized(origin, "invalid_token");
  if (!isConnectorUser(session.user_email)) {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32600, message: "This account is no longer a super admin or technical admin in UnyBase." } },
      { status: 403 }
    );
  }

  const raw = await req.text();
  if (raw.length > 1_000_000) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, { status: 413 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }

  const out = await handleMcp(body, req.headers, toolDeps(db, { id: session.user_id, email: session.user_email }, emailForUser));
  if (out.status === 202) return new NextResponse(null, { status: 202 });
  return NextResponse.json(out.body, { status: out.status, headers: { "Cache-Control": "no-store" } });
}

// No server-to-client stream and no sessions (MCP 2026-07-28; also a
// valid answer for 2025-era clients that try to open one).
export function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
export const DELETE = GET;

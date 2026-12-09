import { NextRequest, NextResponse } from "next/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { OAuthError, registerClient } from "@/lib/connector/store";

// Dynamic Client Registration (RFC 7591) for the UnyBase connector.
// Open by design, but only Claude's own callback URLs are accepted, so a
// registered client can only ever send people back to Claude.

export async function POST(req: NextRequest) {
  if (!hasServiceRole()) return NextResponse.json({ error: "server_error" }, { status: 503 });
  const raw = await req.text();
  if (raw.length > 10_000) return NextResponse.json({ error: "invalid_client_metadata", error_description: "Too large." }, { status: 400 });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "invalid_client_metadata", error_description: "Body must be JSON." }, { status: 400 });
  }
  try {
    const c = await registerClient(serviceClient(), body);
    return NextResponse.json(
      {
        client_id: c.client_id,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: c.client_name ?? undefined,
        redirect_uris: c.redirect_uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    const code = e instanceof OAuthError ? e.code : "server_error";
    const message = e instanceof Error ? e.message : "Registration failed.";
    return NextResponse.json({ error: code, error_description: message }, { status: code === "server_error" ? 500 : 400 });
  }
}

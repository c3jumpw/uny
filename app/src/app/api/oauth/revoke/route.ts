import { NextRequest, NextResponse } from "next/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { revokeByToken } from "@/lib/connector/store";

// RFC 7009 token revocation: ends the connector session the token
// belongs to. Always answers 200, as the RFC asks, so it can't be used
// to test whether a token exists.
export async function POST(req: NextRequest) {
  if (hasServiceRole()) {
    const token = new URLSearchParams(await req.text()).get("token");
    if (token && token.length < 500) await revokeByToken(serviceClient(), token).catch(() => {});
  }
  return new NextResponse(null, { status: 200, headers: { "Cache-Control": "no-store" } });
}

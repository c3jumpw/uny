import { NextRequest, NextResponse } from "next/server";
import { originFromHeaders, protectedResourceMetadata } from "@/lib/connector/oauth";

// RFC 9728 protected resource metadata for the UnyBase connector
// (/api/mcp). Claude reads this from the 401 on /api/mcp to find
// UnyBase's authorization server.
export function GET(req: NextRequest) {
  return NextResponse.json(protectedResourceMetadata(originFromHeaders(req.headers)), {
    headers: { "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*" },
  });
}

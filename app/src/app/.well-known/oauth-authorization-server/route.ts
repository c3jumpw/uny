import { NextRequest, NextResponse } from "next/server";
import { authServerMetadata, originFromHeaders } from "@/lib/connector/oauth";

// RFC 8414 authorization server metadata: UnyBase signs Claude in for
// the connector. See src/lib/connector/oauth.ts.
export function GET(req: NextRequest) {
  return NextResponse.json(authServerMetadata(originFromHeaders(req.headers)), {
    headers: { "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*" },
  });
}

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { getUserRole, canAccessAdmin } from "@/lib/admin";
import { revokeSession } from "@/lib/connector/store";

// Admin → Claude connector: disconnect a Claude session. Your own
// sessions, or anyone's if you are a super admin.
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const role = getUserRole(user.email);
  if (!canAccessAdmin(role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!hasServiceRole()) return NextResponse.json({ error: "server_error" }, { status: 503 });

  const body = (await req.json().catch(() => null)) as { id?: unknown } | null;
  if (!body || typeof body.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const db = serviceClient();
  const { data } = await db.from("connector_sessions").select("id, user_id").eq("id", body.id).maybeSingle();
  const row = data as { id: string; user_id: string } | null;
  if (!row || (row.user_id !== user.id && role !== "super_admin")) {
    return NextResponse.json({ error: "not_found_or_forbidden" }, { status: 404 });
  }
  await revokeSession(db, row.id, user.email ?? "unknown", "Disconnected in UnyBase.");
  return NextResponse.json({ ok: true });
}

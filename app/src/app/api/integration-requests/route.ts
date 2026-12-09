import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { getUserRole, canAccessAdmin, superAdminEmails } from "@/lib/admin";
import { sendNotification } from "@/lib/email";
import { STATUSES, validateRequest, type IntegrationRequest, type RequestStatus } from "@/lib/integrationRequests";

// Integration requests.
//
// POST  { service, need, access, docsUrl?, integrationId? }
//   Super admins and technical admins ask for a lookup or action UnyBase
//   doesn't have yet. Emails the requester and every super admin.
// PATCH { id, status, note? }
//   Super admins only: reviewing, approved, declined or built. Emails
//   the requester.
//
// The table is service-role only (phase 17); who may do what is checked
// here.

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!canAccessAdmin(getUserRole(user.email))) {
    return NextResponse.json({ error: "Only super admins and technical admins can request integrations." }, { status: 403 });
  }
  if (!hasServiceRole()) return NextResponse.json({ error: "server_error" }, { status: 503 });

  const { input, error } = validateRequest(((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>);
  if (!input) return NextResponse.json({ error }, { status: 400 });

  // A card it came from must be one this person can see.
  let cardName: string | null = null;
  if (input.integrationId) {
    const { data } = await supabase.from("integrations").select("id, name").eq("id", input.integrationId).maybeSingle();
    if (!data) return NextResponse.json({ error: "not_found_or_forbidden" }, { status: 404 });
    cardName = (data as { name: string }).name;
  }

  const db = serviceClient();
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await db
    .from("integration_requests")
    .select("id", { count: "exact", head: true })
    .eq("requested_by", user.id)
    .gt("created_at", since);
  if ((count ?? 0) >= 20) return NextResponse.json({ error: "That's 20 requests today. Try again tomorrow." }, { status: 429 });

  const email = user.email ?? "unknown";
  const { data: row, error: insertError } = await db
    .from("integration_requests")
    .insert({
      requested_by: user.id,
      requested_by_email: email,
      integration_id: input.integrationId,
      integration_name: cardName,
      service: input.service,
      need: input.need,
      access: input.access,
      docs_url: input.docsUrl,
    })
    .select("*")
    .single();
  if (insertError || !row) return NextResponse.json({ error: "Couldn't save the request." }, { status: 500 });
  const request = row as IntegrationRequest;

  const vars = {
    service: request.service,
    need: request.need,
    access: request.access,
    requester: email,
    card: cardName ?? "",
    docs: request.docs_url ?? "",
  };
  const admins = superAdminEmails();
  const sends: Promise<unknown>[] = [];
  if (!admins.includes(email.toLowerCase())) {
    sends.push(
      sendNotification({ to: email, toUserId: user.id, template: "integration_request_received", vars, dedupeKey: `intreq:${request.id}:received` })
    );
  }
  for (const admin of admins) {
    sends.push(sendNotification({ to: admin, template: "integration_request_admin", vars, dedupeKey: `intreq:${request.id}:admin:${admin}` }));
  }
  await Promise.allSettled(sends);

  return NextResponse.json({ ok: true, request });
}

export async function PATCH(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (getUserRole(user.email) !== "super_admin") {
    return NextResponse.json({ error: "Only super admins can decide integration requests." }, { status: 403 });
  }
  if (!hasServiceRole()) return NextResponse.json({ error: "server_error" }, { status: 503 });

  const body = (await req.json().catch(() => null)) as { id?: unknown; status?: unknown; note?: unknown } | null;
  const id = typeof body?.id === "string" && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : null;
  const status = STATUSES.includes(body?.status as RequestStatus) ? (body!.status as RequestStatus) : null;
  if (!id || !status || status === "new") return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 1000) : null;

  const db = serviceClient();
  const now = new Date().toISOString();
  const email = user.email ?? "unknown";
  const { data, error } = await db
    .from("integration_requests")
    .update({ status, decision_note: note || null, decided_by_email: email, decided_at: now, updated_at: now })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) return NextResponse.json({ error: "Couldn't update the request." }, { status: 500 });
  if (!data) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const request = data as IntegrationRequest;

  if (request.requested_by_email && request.requested_by_email.toLowerCase() !== email.toLowerCase()) {
    await sendNotification({
      to: request.requested_by_email,
      toUserId: request.requested_by,
      template: "integration_request_update",
      vars: { service: request.service, need: request.need, status, note: note ?? "", decidedBy: email },
      dedupeKey: `intreq:${request.id}:${status}:${now}`,
    }).catch(() => undefined);
  }
  return NextResponse.json({ ok: true, request });
}

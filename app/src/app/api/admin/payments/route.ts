import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getUserRole } from "@/lib/admin";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { attachEvents, waitingEventsFor } from "@/lib/paymentMatching";

// Super admin: deal with a payment systeme.io sent for an email that
// has no UnyBase account (Admin -> Subscriptions -> Unmatched payments).
//
//   link     attach it, and anything else waiting under the same payer
//            email, to the account with `account_email`, then apply it
//            (a payment activates the account)
//   dismiss  set it aside without touching any account (a test sale,
//            or one refunded before anyone signed up)
//
// Both are recorded in admin_actions with the reason.
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (getUserRole(user.email) !== "super_admin") {
    return NextResponse.json({ error: "Only a super admin can link payments." }, { status: 403 });
  }
  if (!hasServiceRole()) return NextResponse.json({ error: "Service role not configured." }, { status: 500 });

  const body = await req.json().catch(() => null);
  const action = body?.action as "link" | "dismiss" | undefined;
  const eventId = typeof body?.event_id === "string" ? body.event_id : null;
  if (!eventId || (action !== "link" && action !== "dismiss")) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 300) : null;

  const service = serviceClient();
  const { data: ev } = await service
    .from("subscription_events")
    .select("id, user_id, processed, customer_email, event_type")
    .eq("id", eventId)
    .maybeSingle();
  const event = ev as
    | { id: string; user_id: string | null; processed: boolean; customer_email: string | null; event_type: string }
    | null;
  if (!event) return NextResponse.json({ error: "That payment is no longer listed." }, { status: 404 });
  if (event.user_id || event.processed) {
    return NextResponse.json({ error: "That payment has already been dealt with. Refresh the page." }, { status: 409 });
  }

  if (action === "dismiss") {
    await service.from("subscription_events").update({ processed: true }).eq("id", event.id).is("user_id", null);
    await supabase.from("admin_actions").insert({
      admin_user_id: user.id,
      admin_email: user.email ?? "unknown",
      target_user_id: null,
      target_email: event.customer_email,
      action_type: "payment_dismissed",
      notes: note,
      metadata: { event_id: event.id, event_type: event.event_type },
    });
    return NextResponse.json({ ok: true });
  }

  const accountEmail =
    typeof body.account_email === "string" ? body.account_email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(accountEmail)) {
    return NextResponse.json({ error: "Enter the email of their UnyBase account." }, { status: 400 });
  }
  const { data: found } = await service.rpc("find_user_id_by_email", { p_email: accountEmail });
  const targetUserId = typeof found === "string" ? found : null;
  if (!targetUserId) {
    return NextResponse.json(
      { error: `No UnyBase account uses ${accountEmail}. Check the spelling, or ask them to sign up first.` },
      { status: 404 }
    );
  }

  // This event plus anything else waiting under the same payer email,
  // so a later cancellation or refund is applied in order too.
  let events = event.customer_email ? await waitingEventsFor(service, event.customer_email) : [];
  if (!events.some((e) => e.id === event.id)) {
    const { data: one } = await service
      .from("subscription_events")
      .select("id, event_type, customer_email, payload, received_at")
      .eq("id", event.id)
      .is("user_id", null)
      .eq("processed", false);
    events = (one as typeof events | null) ?? [];
  }
  if (events.length === 0) {
    return NextResponse.json({ error: "That payment has already been dealt with. Refresh the page." }, { status: 409 });
  }
  const result = await attachEvents(service, {
    userId: targetUserId,
    accountEmail,
    events,
    source: "admin",
  });

  await supabase.from("admin_actions").insert({
    admin_user_id: user.id,
    admin_email: user.email ?? "unknown",
    target_user_id: targetUserId,
    target_email: accountEmail,
    action_type: "payment_linked",
    notes: note ?? (event.customer_email ? `Paid as ${event.customer_email}` : null),
    metadata: { event_id: event.id, payer_email: event.customer_email, linked: result.linked, applied: result.applied },
  });

  return NextResponse.json({ ok: true, ...result });
}

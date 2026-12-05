import { NextRequest, NextResponse } from "next/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { contactBilling, systemeConfigured } from "@/lib/systeme";
import { syncAccountWithSysteme } from "@/lib/systemeSync";
import { pickString } from "@/lib/systemeEvents";
import { inferPlanFromText, planById } from "@/lib/plans";
import { sendNotification } from "@/lib/email";

// systeme.io -> UnyBase, with no secret to keep.
//
// For the "Send webhook" action on the UnyBase order forms' automation
// rules (New sale, Sale canceled). The request is only a nudge: it says
// which email to look at, and UnyBase then reads that contact's
// subscriptions from the systeme.io API with its own key and acts on
// what systeme.io itself reports (src/lib/systemeSync.ts). A forged
// request can therefore change nothing; at most it makes us look.
//
//   account with that email -> sync it now (active / cancelled / ...)
//   no account, and systeme.io shows a running UnyBase subscription
//     -> keep it as an unmatched payment (it links when they sign up)
//        and email the payer and the super admins, once a day at most
//
// The token webhook next door (/api/webhooks/systeme) still works for
// anything that sends its token.
export const maxDuration = 30;

export async function GET() {
  return NextResponse.json({ ok: true, endpoint: "systeme.io sync webhook" });
}

export async function POST(req: NextRequest) {
  if (!systemeConfigured() || !hasServiceRole()) {
    return NextResponse.json({ ok: false, error: "not configured" }, { status: 503 });
  }
  const raw = await req.text();
  if (raw.length > 200_000) return NextResponse.json({ ok: false }, { status: 413 });
  let payload: unknown = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    const form = new URLSearchParams(raw);
    payload = Object.fromEntries(form.entries());
  }
  const email = (
    pickString(
      payload,
      ["data", "customer", "email"],
      ["customer", "email"],
      ["data", "contact", "email"],
      ["contact", "email"],
      ["data", "email"],
      ["email"]
    ) ??
    req.nextUrl.searchParams.get("email") ??
    ""
  )
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ ok: true, ignored: "no email" });
  }

  const service = serviceClient();
  const { data: found } = await service.rpc("find_user_id_by_email", { p_email: email });
  const userId = typeof found === "string" ? found : null;

  if (userId) {
    const { data: row } = await service
      .from("subscription_status")
      .select("subscription_state, last_payment_failed_at, billing_exempt")
      .eq("user_id", userId)
      .maybeSingle();
    const r = await syncAccountWithSysteme(service, {
      userId,
      email,
      row: row as { subscription_state: string; last_payment_failed_at: string | null; billing_exempt: boolean | null } | null,
    });
    return NextResponse.json({ ok: true, matched: true, action: r.action });
  }

  // No account yet: only act on what systeme.io confirms.
  const b = await contactBilling(email, null);
  const live = b.subscriptions.find((s) => s.status === "active" && !s.cancelledAt);
  if (!live) return NextResponse.json({ ok: true, matched: false, paid: false });

  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { data: waiting } = await service
    .from("subscription_events")
    .select("id")
    .is("user_id", null)
    .eq("processed", false)
    .eq("customer_email", email)
    .gte("received_at", since)
    .limit(1);
  if (!waiting?.length) {
    await service.from("subscription_events").insert({
      user_id: null,
      event_type: "sale.completed",
      customer_email: email,
      systeme_customer_id: b.contactId,
      systeme_subscription_id: live.id,
      payload: { source: "systeme sync webhook (confirmed via API)", pricePlan: { name: live.planName } },
      processed: false,
    });
  }

  const inferred = inferPlanFromText(live.planName);
  const planName = inferred.plan ? planById(inferred.plan)?.name ?? "" : "";
  const day = new Date().toISOString().slice(0, 10);
  await sendNotification({
    to: email,
    template: "payment_unmatched_client",
    vars: { email, planName, plan: inferred.plan ?? "" },
    dedupeKey: `payment_unmatched_client:${email}:${day}`,
    metadata: { source: "sync-webhook" },
  });
  for (const admin of (process.env.SUPER_ADMIN_EMAILS || "").split(",").map((x) => x.trim()).filter(Boolean)) {
    await sendNotification({
      to: admin,
      template: "payment_unmatched_admin",
      vars: { clientEmail: email, planName: live.planName ?? planName },
      dedupeKey: `payment_unmatched_admin:${admin}:${email}:${day}`,
      metadata: { source: "sync-webhook" },
    });
  }
  return NextResponse.json({ ok: true, matched: false, paid: true });
}

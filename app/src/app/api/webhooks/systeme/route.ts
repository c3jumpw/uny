import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { sendNotification } from "@/lib/email";
import { markPaid, markCancelled, markPaymentFailed } from "@/lib/billing";
import { inferPlanFromText, planById } from "@/lib/plans";
import { syncAccountWithSysteme } from "@/lib/systemeSync";
import { contactBilling } from "@/lib/systeme";
import {
  TAG_ADDED_EVENTS,
  classifyProductEvent,
  normaliseEvent,
  pickString,
  pricePlanLabel,
} from "@/lib/systemeEvents";

// systeme.io webhook endpoint.
//
// Auth: shared secret in the ?token= query param, compared to
// SYSTEME_WEBHOOK_TOKEN. Query-param auth is fine here because
// systeme.io does not sign payloads with an HMAC — the token IS
// the auth, and HTTPS protects it in transit.
//
// Contract: always returns 200 unless the token is wrong. Even
// events we do not recognize get logged to subscription_events so
// we can inspect them later and expand the state model without
// losing history.
//
// State transitions we act on right now:
//   payment.succeeded, invoice.paid, subscription.renewed
//     -> mark active, clear last_payment_failed_at
//   payment.failed, invoice.failed
//     -> mark lapsed, set last_payment_failed_at (starts the
//        grace/warning/escalated/cutoff-recommended clock)
//   subscription.cancelled
//     -> mark cancelled
//
// Unknown event types are logged with processed=false so we can
// grep for them later and expand the switch.
//
// User matching: by customer_email. If we cannot match (the person
// paid before signing up, or with a different email), user_id stays
// null on the events row and status is left untouched. A payment like
// that emails the payer (create your account with this email) and the
// super admins, and is attached later by src/lib/paymentMatching.ts:
// automatically when that email signs up, or by a super admin on
// Admin -> Subscriptions -> Unmatched payments.
//
// This endpoint uses the Supabase service role via SRK if
// available, which bypasses RLS. If SRK is not set (early phase),
// it falls back to the anon key — inserts still work because we've
// added an insert policy for it below, but user matching won't
// find auth.users. Prefer SRK.

// Event name from any request header that carries one.
function eventFromHeaders(req: NextRequest): string | null {
  for (const [k, v] of req.headers.entries()) {
    if (/event/i.test(k) && v && !/^(text|application)\//.test(v)) return v;
  }
  return null;
}

function hasOrderData(obj: unknown): boolean {
  if (!obj || typeof obj !== "object") return false;
  const o = obj as Record<string, unknown>;
  const d = (o.data && typeof o.data === "object" ? o.data : {}) as Record<string, unknown>;
  return ["order", "order_item", "orderItem", "offer_price_plan", "pricePlan", "offerPricePlan"].some(
    (k) => k in o || k in d
  );
}

function superAdmins(): string[] {
  return (process.env.SUPER_ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function getServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function POST(req: NextRequest) {
  const expected = process.env.SYSTEME_WEBHOOK_TOKEN;
  const provided = req.nextUrl.searchParams.get("token");
  if (!expected || provided !== expected) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const rawEvent =
    pickString(payload, ["type"], ["event"], ["event_type"], ["eventType"]) ??
    eventFromHeaders(req) ??
    pickString(payload, ["name"]) ??
    "unknown";
  let eventType = normaliseEvent(rawEvent);
  // A webhook registered for one event can say which in its URL
  // (?event=sale.canceled): systeme.io's sale payloads look the same
  // for a new sale and a cancellation.
  const urlEvent = req.nextUrl.searchParams.get("event");
  if (urlEvent) eventType = normaliseEvent(urlEvent);
  // Unlabelled payload that carries an order: a sale. Logged as such so
  // the raw payload in subscription_events shows how we read it.
  if (eventType === "unknown" && hasOrderData(payload)) eventType = "sale.completed";
  const customerEmail = pickString(
    payload,
    ["data", "customer", "email"],
    ["customer", "email"],
    ["data", "contact", "email"],
    ["contact", "email"],
    ["data", "email"],
    ["email"]
  );
  const pricePlanName = pricePlanLabel(payload);
  // Other Unywebs products' sales arrive here too; they are logged and ignored.
  const kind = classifyProductEvent(eventType, payload);
  const customerId = pickString(
    payload,
    ["data", "customer", "id"],
    ["customer", "id"],
    ["data", "customer_id"]
  );
  const subscriptionId = pickString(
    payload,
    ["data", "subscription", "id"],
    ["subscription", "id"],
    ["data", "subscription_id"]
  );

  const supabase = getServiceClient();

  // Match user by email via RPC (service role can read auth.users;
  // RPC keeps the query narrow and lets us stay agnostic to schema
  // access levels).
  let userId: string | null = null;
  if (customerEmail) {
    const { data: matchedId } = await supabase.rpc(
      "find_user_id_by_email",
      { p_email: customerEmail.toLowerCase() }
    );
    if (typeof matchedId === "string") userId = matchedId;
  }

  const { data: inserted, error: insertError } = await supabase
    .from("subscription_events")
    .insert({
      user_id: userId,
      event_type: eventType,
      customer_email: customerEmail,
      systeme_customer_id: customerId,
      systeme_subscription_id: subscriptionId,
      payload: payload as object,
      processed: false,
    })
    .select("id")
    .single();
  if (insertError) {
    console.error("[systeme webhook] event log insert failed", insertError);
  }
  const eventId = (inserted as { id: string } | null)?.id ?? null;
  const now = new Date().toISOString();
  const day = now.slice(0, 10);

  // A tag on a contact is not proof of payment: UnyBase adds the
  // customer tag itself (sync, imports), and systeme.io echoes that back
  // here. So a "paid" tag only prompts a check of the contact's actual
  // subscriptions with systeme.io (syncAccountWithSysteme); only a sale
  // event activates directly.
  const tagOnly = TAG_ADDED_EVENTS.has(eventType);

  if (userId && kind === "paid" && tagOnly) {
    const { data: row } = await supabase
      .from("subscription_status")
      .select("subscription_state, last_payment_failed_at, billing_exempt")
      .eq("user_id", userId)
      .maybeSingle();
    if (customerEmail) {
      await syncAccountWithSysteme(supabase, {
        userId,
        email: customerEmail,
        row: row as { subscription_state: string; last_payment_failed_at: string | null; billing_exempt: boolean | null } | null,
      });
    }
    if (eventId) await supabase.from("subscription_events").update({ processed: true }).eq("id", eventId);
  } else if (userId) {
    if (kind === "paid") {
      const inferred = inferPlanFromText(pricePlanName);
      await markPaid(supabase, {
        userId,
        email: customerEmail,
        plan: inferred.plan,
        cycle: inferred.cycle,
        source: "webhook",
      });
    } else if (kind === "failed") {
      await markPaymentFailed(supabase, { userId, email: customerEmail, eventType });
    } else if (kind === "cancelled") {
      await markCancelled(supabase, { userId, email: customerEmail });
    }
    if (kind !== "other" && eventId) {
      await supabase.from("subscription_events").update({ processed: true }).eq("id", eventId);
    }
  } else if (kind === "paid" && customerEmail && (!tagOnly || (await runningUnyBaseSubscription(customerEmail)))) {
    // Paid, but no account has this email. Tell the payer how to get
    // in (sign up with this same email and it links by itself), and
    // tell the super admins in case they used a different email.
    const inferred = inferPlanFromText(pricePlanName);
    const planName = inferred.plan ? planById(inferred.plan)?.name ?? "" : "";
    const who = customerEmail.trim().toLowerCase();
    await sendNotification({
      to: customerEmail,
      template: "payment_unmatched_client",
      vars: { email: customerEmail, planName, plan: inferred.plan ?? "" },
      dedupeKey: `payment_unmatched_client:${who}:${day}`,
      metadata: { eventType, eventId },
    });
    for (const adminEmail of superAdmins()) {
      await sendNotification({
        to: adminEmail,
        template: "payment_unmatched_admin",
        vars: { clientEmail: customerEmail, planName: pricePlanName ?? planName },
        dedupeKey: `payment_unmatched_admin:${adminEmail}:${who}:${day}`,
        metadata: { eventType, eventId },
      });
    }
  }

  return NextResponse.json({ ok: true, matched: userId !== null });
}

// Health check. With ?token=… it also says whether that token is the
// one this deployment expects, so a webhook URL can be verified by
// opening it in a browser instead of waiting for a real sale. The
// token itself is never echoed back.
export async function GET(req: NextRequest) {
  const provided = req.nextUrl.searchParams.get("token");
  const expected = process.env.SYSTEME_WEBHOOK_TOKEN;
  if (provided === null) {
    return NextResponse.json({ ok: true, endpoint: "systeme webhook" });
  }
  return NextResponse.json({
    ok: true,
    endpoint: "systeme webhook",
    token: !expected ? "not_configured" : provided === expected ? "valid" : "invalid",
  });
}

// For a tag event with no account behind it: only treat it as a payment
// when systeme.io shows a running UnyBase subscription for the email.
async function runningUnyBaseSubscription(email: string): Promise<boolean> {
  const b = await contactBilling(email, null);
  return b.subscriptions.some((x) => x.status === "active" && !x.cancelledAt);
}

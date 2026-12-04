import type { SupabaseClient } from "@supabase/supabase-js";
import { sendNotification } from "@/lib/email";
import {
  addTag,
  removeTag,
  setExclusiveTag,
  SIGNUP_TAG,
  CUSTOMER_TAG,
  CANCELLED_TAG,
  PLAN_TAGS,
  CYCLE_TAGS,
} from "@/lib/systeme";
import { planById, type Cycle, type PlanId } from "@/lib/plans";
import { CANCEL_ACCESS_DAYS } from "@/lib/subscriptionStatus";

// One place that turns "we know this person paid" into account state,
// whichever way we found out (systeme.io webhook, the pull check on
// /plans, or an admin marking a trial converted).
//
//   - subscription_status -> active, failure clock cleared
//   - a running manual trial is marked converted
//   - systeme.io: add the customer tag, drop the signup tag
//   - one "payment confirmed" email, ever (renewals don't resend)

export async function markPaid(
  service: SupabaseClient,
  opts: {
    userId: string;
    email: string | null;
    plan?: PlanId | null;
    cycle?: Cycle | null;
    source: "webhook" | "pull_check" | "admin";
  }
): Promise<{ firstPayment: boolean }> {
  const now = new Date().toISOString();
  const { data: before } = await service
    .from("subscription_status")
    .select("last_payment_at, trial_ends_at, trial_converted_at, intended_plan, intended_cycle, systeme_customer_tagged_at")
    .eq("user_id", opts.userId)
    .maybeSingle();
  const prev = (before as Record<string, string | null> | null) ?? {};
  const firstPayment = !prev.last_payment_at;

  await service
    .from("subscription_status")
    .update({
      subscription_state: "active",
      last_payment_at: now,
      last_payment_failed_at: null,
      updated_at: now,
      ...(prev.trial_ends_at && !prev.trial_converted_at ? { trial_converted_at: now } : {}),
    })
    .eq("user_id", opts.userId);

  // Separate write: these columns arrive with the phase 10 migration,
  // and a missing column must not undo the activation above.
  const plan = opts.plan ?? (prev.intended_plan as PlanId | null) ?? null;
  const cycle = opts.cycle ?? (prev.intended_cycle as Cycle | null) ?? null;
  await service
    .from("subscription_status")
    .update({ active_plan: plan, active_cycle: cycle })
    .eq("user_id", opts.userId);
  // Paying again ends any post-cancel access window (phase 13 columns).
  await service
    .from("subscription_status")
    .update({ cancelled_at: null, access_until: null })
    .eq("user_id", opts.userId);

  if (opts.email) {
    const tagged = await addTag(opts.email, CUSTOMER_TAG, opts.userId);
    if (tagged.ok) {
      await service
        .from("subscription_status")
        .update({ systeme_customer_tagged_at: now })
        .eq("user_id", opts.userId);
      await removeTag(opts.email, SIGNUP_TAG, opts.userId);
      await removeTag(opts.email, CANCELLED_TAG, opts.userId);
    }
    // Plan / cycle segments only from confirmed payment details (the
    // webhook's price option, or a plan tag already on the contact),
    // never from what someone merely clicked on /plans.
    if (opts.plan) {
      await setExclusiveTag(opts.email, PLAN_TAGS[opts.plan], Object.values(PLAN_TAGS), opts.userId);
    }
    if (opts.cycle) {
      await setExclusiveTag(opts.email, CYCLE_TAGS[opts.cycle], Object.values(CYCLE_TAGS), opts.userId);
    }

    // Only on the first payment: a renewal, or an imported client who
    // was already paying, should not get a "welcome aboard" email.
    if (firstPayment) await sendNotification({
      to: opts.email,
      toUserId: opts.userId,
      template: "payment_confirmed",
      vars: plan ? { planName: planById(plan)?.name ?? plan } : {},
      dedupeKey: `payment_confirmed:${opts.userId}`,
      metadata: { source: opts.source },
    });
  }

  return { firstPayment };
}

// A cancelled subscription (systeme.io "Sale canceled": a cancelled
// subscription or a refund). State -> cancelled, and someone who had
// the dashboard keeps it for CANCEL_ACCESS_DAYS (access_until), then
// sees the plan picker. Client sites and automations are not touched:
// only an admin cuts those off. The contact moves from the customer
// segment to the cancelled one, and the customer and super admins get
// one email each.
export async function markCancelled(
  service: SupabaseClient,
  opts: { userId: string; email: string | null }
): Promise<{ accessUntil: string | null }> {
  const now = new Date();
  const { data: before } = await service
    .from("subscription_status")
    .select("subscription_state, access_until, billing_exempt")
    .eq("user_id", opts.userId)
    .maybeSingle();
  const prev = (before as { subscription_state?: string; access_until?: string | null; billing_exempt?: boolean } | null) ?? {};
  // A repeat of the same cancellation must not push the date out.
  if (prev.subscription_state === "cancelled") return { accessUntil: prev.access_until ?? null };

  const hadAccess = prev.subscription_state === "active" || prev.subscription_state === "lapsed";
  const accessUntil = hadAccess ? new Date(now.getTime() + CANCEL_ACCESS_DAYS * 86_400_000).toISOString() : null;

  await service
    .from("subscription_status")
    .update({ subscription_state: "cancelled", updated_at: now.toISOString() })
    .eq("user_id", opts.userId);
  // Separate write: phase 13 columns; a missing column must not undo the above.
  await service
    .from("subscription_status")
    .update({ cancelled_at: now.toISOString(), access_until: accessUntil })
    .eq("user_id", opts.userId);

  if (opts.email) {
    const r = await addTag(opts.email, CANCELLED_TAG, opts.userId);
    if (r.ok) await removeTag(opts.email, CUSTOMER_TAG, opts.userId);
  }

  if (!prev.billing_exempt) {
    const until = accessUntil
      ? new Date(accessUntil).toLocaleDateString("en-US", {
          weekday: "long",
          month: "long",
          day: "numeric",
          year: "numeric",
          timeZone: "UTC",
        })
      : "";
    const day = now.toISOString().slice(0, 10);
    if (opts.email) {
      await sendNotification({
        to: opts.email,
        toUserId: opts.userId,
        template: "subscription_cancelled_client",
        vars: { until },
        dedupeKey: `subscription_cancelled_client:${opts.userId}:${day}`,
      });
    }
    for (const admin of (process.env.SUPER_ADMIN_EMAILS || "").split(",").map((x) => x.trim()).filter(Boolean)) {
      await sendNotification({
        to: admin,
        template: "subscription_cancelled_admin",
        vars: { clientEmail: opts.email ?? "A client", until },
        dedupeKey: `subscription_cancelled_admin:${admin}:${opts.userId}:${day}`,
      });
    }
  }
  return { accessUntil };
}

// A failed subscription payment (systeme.io webhook, or the
// "Subscription payment failed" rule's tag found by the sync). The
// account goes to lapsed, which starts the admin ladder (grace,
// warning, escalated, cutoff recommended) from last_payment_failed_at.
// Nothing is switched off: the client keeps the dashboard and a human
// decides. Two emails, each at most once a day: a low-key heads-up to
// the client and an alert to every super admin. Exempt workspaces have
// no billing relationship, so nothing is sent for them.
export async function markPaymentFailed(
  service: SupabaseClient,
  opts: { userId: string; email: string | null; eventType?: string }
): Promise<void> {
  const now = new Date().toISOString();
  await service
    .from("subscription_status")
    .update({ subscription_state: "lapsed", last_payment_failed_at: now, updated_at: now })
    .eq("user_id", opts.userId);

  const { data: exemptRow } = await service
    .from("subscription_status")
    .select("billing_exempt")
    .eq("user_id", opts.userId)
    .maybeSingle();
  if ((exemptRow as { billing_exempt?: boolean } | null)?.billing_exempt) return;

  const day = now.slice(0, 10);
  if (opts.email) {
    await sendNotification({
      to: opts.email,
      toUserId: opts.userId,
      template: "payment_failed_client",
      dedupeKey: `payment_failed_client:${opts.userId}:${day}`,
      metadata: { eventType: opts.eventType ?? null },
    });
  }
  for (const admin of (process.env.SUPER_ADMIN_EMAILS || "").split(",").map((x) => x.trim()).filter(Boolean)) {
    await sendNotification({
      to: admin,
      template: "payment_failed_admin",
      vars: { clientEmail: opts.email ?? "unknown" },
      dedupeKey: `payment_failed_admin:${admin}:${opts.userId}:${day}`,
      metadata: { eventType: opts.eventType ?? null },
    });
  }
}

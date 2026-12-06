import type { SupabaseClient } from "@supabase/supabase-js";
import { markCancelled, markPaid, markPaymentFailed } from "@/lib/billing";
import {
  contactBilling,
  removeTag,
  setExclusiveTag,
  FAILED_TAG,
  PLAN_TAGS,
  CYCLE_TAGS,
  type SystemeSubscription,
} from "@/lib/systeme";
import { inferPlanFromText } from "@/lib/plans";

// Billing state pulled from systeme.io, so UnyBase stays right even if
// no webhook ever arrives. systeme.io has no webhook for renewals or
// failed payments, so this is also the only way to see those.
//
// Per account, from the contact's UnyBase subscriptions and tags:
//   live subscription (active, not set to end)
//     never paid / cancelled  -> active (payment confirmed)
//     lapsed, quiet 7+ days   -> active again (the retry went through)
//   payment-failed tag on a live subscription -> lapsed (tag removed,
//     so the next failure shows up again)
//   no live or ending subscription, at least one ended, account
//     active or lapsed        -> cancelled (14-day access window)
// An active subscription with an end date (cancelled at the end of the
// paid period) keeps the account active until systeme.io ends it.
//
// Runs nightly from the sweep, from Admin -> "Sync with systeme.io",
// and for the signed-in person on /plans and "I've already paid".

export type SyncAction = "activated" | "recovered" | "payment_failed" | "cancelled" | "none" | "unchecked";

const RECOVER_AFTER_DAYS = 7;
const ENDED = new Set(["cancelled", "canceled", "completed", "incomplete_expired", "expired"]);

type Row = {
  subscription_state: string;
  last_payment_failed_at?: string | null;
  billing_exempt?: boolean | null;
};

function isLive(s: SystemeSubscription) {
  return (s.status === "active" || s.status === "in_charge") && !s.cancelledAt;
}
function isEnding(s: SystemeSubscription) {
  return s.status === "active" && Boolean(s.cancelledAt);
}

export async function syncAccountWithSysteme(
  service: SupabaseClient,
  opts: { userId: string; email: string; row: Row | null }
): Promise<{ action: SyncAction; detail?: string; subscriptions?: number }> {
  const { userId, email } = opts;
  const row = opts.row;
  if (!row || row.billing_exempt) return { action: "none" };

  const b = await contactBilling(email, userId);
  if (!b.checked) return { action: "unchecked", detail: b.detail };
  if (!b.contactId) return { action: "none", detail: "no systeme.io contact" };

  const subs = b.subscriptions;
  if (subs.length === 0) return { action: "none", detail: "no UnyBase subscription", subscriptions: 0 };
  const live = subs.filter(isLive);
  const ending = subs.filter(isEnding);
  const ended = subs.filter((s) => ENDED.has(s.status));
  const failedTag = b.tags.some((t) => t.toLowerCase() === FAILED_TAG.toLowerCase());
  const state = row.subscription_state;
  const newest = [...live].sort((a, z) => (z.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0];

  // A failed charge on a subscription that is still running.
  if (failedTag && (live.length || ending.length)) {
    if (state !== "cancelled") await markPaymentFailed(service, { userId, email, eventType: "systeme.sync.payment_failed" });
    await removeTag(email, FAILED_TAG, userId);
    return { action: "payment_failed" };
  }
  if (failedTag) await removeTag(email, FAILED_TAG, userId);

  if (newest && newest.status === "active") {
    if (state === "never_paid" || state === "cancelled") {
      const { plan, cycle } = inferPlanFromText(newest.planName);
      await markPaid(service, { userId, email, plan, cycle, source: "pull_check" });
      return { action: "activated", detail: newest.planName ?? undefined };
    }
    if (state === "lapsed") {
      const failedAt = row.last_payment_failed_at ? Date.parse(row.last_payment_failed_at) : 0;
      if (!failedAt || Date.now() - failedAt > RECOVER_AFTER_DAYS * 86_400_000) {
        const { plan, cycle } = inferPlanFromText(newest.planName);
        await markPaid(service, { userId, email, plan, cycle, source: "pull_check" });
        return { action: "recovered" };
      }
    }
    // Already active: keep the plan and cycle segments in systeme.io in
    // line with what they actually pay for (imports and renewals never
    // set them).
    if (state === "active") {
      const { plan, cycle } = inferPlanFromText(newest.planName);
      const has = (t: string) => b.tags.some((x) => x.toLowerCase() === t.toLowerCase());
      if (plan && !has(PLAN_TAGS[plan])) await setExclusiveTag(email, PLAN_TAGS[plan], Object.values(PLAN_TAGS), userId);
      if (cycle && !has(CYCLE_TAGS[cycle])) await setExclusiveTag(email, CYCLE_TAGS[cycle], Object.values(CYCLE_TAGS), userId);
    }
    return { action: "none" };
  }

  if (!live.length && !ending.length && ended.length && (state === "active" || state === "lapsed")) {
    await markCancelled(service, { userId, email });
    return { action: "cancelled" };
  }
  return { action: "none" };
}

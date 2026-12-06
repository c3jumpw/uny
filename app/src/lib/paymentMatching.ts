import type { SupabaseClient } from "@supabase/supabase-js";
import { markCancelled, markPaid } from "@/lib/billing";
import { classifyWaitingEvent, planOfEvent, type EventKind } from "@/lib/systemeEvents";

// Payments that arrived before we could tell whose they were.
//
// The systeme.io webhook matches a sale to an account by email. When no
// account has that email yet (someone paid before signing up, or a
// moment before their signup finished) the event is kept with no
// account on it. Two ways it gets attached later:
//
//   - automatically, the next time someone with that (confirmed) email
//     opens /plans or presses "I've already paid", and
//   - by a super admin on Admin -> Subscriptions -> Unmatched payments,
//     when the person paid with a different email than their account's.
//
// The newest decisive event wins: a payment activates the account; a
// cancellation or refund after it only marks an active account
// cancelled (nothing is cut off, as everywhere else).

type EventRow = {
  id: string;
  event_type: string;
  customer_email: string | null;
  payload: unknown;
  received_at: string;
};

export type MatchResult = {
  /** How many waiting events were attached to the account. */
  linked: number;
  /** What the account was changed to, if anything. */
  applied: "paid" | "cancelled" | null;
};

// Backslash-escape LIKE wildcards so "a_b@x.com" can't match "axb@x.com".
function likeExact(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Unmatched, not-yet-handled events for an email (oldest first). */
export async function waitingEventsFor(service: SupabaseClient, email: string): Promise<EventRow[]> {
  const wanted = email.trim().toLowerCase();
  if (!wanted) return [];
  const { data } = await service
    .from("subscription_events")
    .select("id, event_type, customer_email, payload, received_at")
    .is("user_id", null)
    .eq("processed", false)
    .ilike("customer_email", likeExact(wanted))
    .order("received_at", { ascending: true })
    .limit(50);
  return ((data as EventRow[] | null) ?? []).filter((e) => e.customer_email?.trim().toLowerCase() === wanted);
}

/**
 * Attach waiting events to an account and apply what they say.
 * `events` defaults to everything waiting for the account's own email.
 */
export async function attachEvents(
  service: SupabaseClient,
  opts: {
    userId: string;
    /** The account's email: systeme.io tags and the confirmation email go here. */
    accountEmail: string | null;
    events: EventRow[];
    source: "pull_check" | "admin";
  }
): Promise<MatchResult> {
  const { userId, accountEmail, events, source } = opts;
  if (events.length === 0) return { linked: 0, applied: null };

  const kinds = events.map((e) => ({ e, kind: classifyWaitingEvent(e.event_type, e.payload) as EventKind }));
  const decisive = kinds.filter((k) => k.kind === "paid" || k.kind === "cancelled");
  const last = decisive.at(-1);

  // Claim them first, and only the ones still unclaimed, so two tabs
  // (or the webhook and a page load) can't both apply the same payment.
  const { data: claimed } = await service
    .from("subscription_events")
    .update({ user_id: userId, processed: true })
    .in(
      "id",
      events.map((e) => e.id)
    )
    .is("user_id", null)
    .select("id");
  const claimedIds = new Set(((claimed as { id: string }[] | null) ?? []).map((r) => r.id));
  if (claimedIds.size === 0) return { linked: 0, applied: null };
  if (!last || !claimedIds.has(last.e.id)) return { linked: claimedIds.size, applied: null };

  if (last.kind === "paid") {
    const { plan, cycle } = planOfEvent(last.e.payload);
    await markPaid(service, { userId, email: accountEmail, plan, cycle, source });
    return { linked: claimedIds.size, applied: "paid" };
  }

  // A cancellation or refund. Only an account that is currently active
  // changes; one that never got going just keeps seeing the plan picker.
  const { data: status } = await service
    .from("subscription_status")
    .select("subscription_state")
    .eq("user_id", userId)
    .maybeSingle();
  if ((status as { subscription_state?: string } | null)?.subscription_state === "active") {
    await markCancelled(service, { userId, email: accountEmail });
    return { linked: claimedIds.size, applied: "cancelled" };
  }
  return { linked: claimedIds.size, applied: null };
}

/**
 * The automatic path: payments waiting under the signed-in person's own
 * email. Only for a confirmed email, so nobody can collect someone
 * else's payment by signing up with their address.
 */
export async function claimWaitingPayments(
  service: SupabaseClient,
  user: { id: string; email?: string | null; email_confirmed_at?: string | null }
): Promise<MatchResult> {
  if (!user.email || !user.email_confirmed_at) return { linked: 0, applied: null };
  try {
    const events = await waitingEventsFor(service, user.email);
    return await attachEvents(service, {
      userId: user.id,
      accountEmail: user.email,
      events,
      source: "pull_check",
    });
  } catch (err) {
    console.error("[payments] matching waiting payments failed", err);
    return { linked: 0, applied: null };
  }
}

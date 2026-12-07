import { PAID_TAGS, isUnyBasePlanName } from "@/lib/systeme";
import { inferPlanFromText, type Cycle, type PlanId } from "@/lib/plans";

// How a systeme.io webhook event is read. Shared by the webhook (which
// acts on events as they arrive) and by payment matching (which acts on
// events that arrived before the payer had a UnyBase account).

// Event names are normalised (lower-case, any separator -> ".") so
// "NEW_SALE", "new-sale" and "new.sale" all match. systeme.io sends
// different shapes depending on where the webhook is configured:
//   - automation rule "send webhook" after a sale: type
//     "customer.sale.completed", email at data.customer.email
//   - Settings > Webhooks: "New sale", "Sale canceled",
//     "Contact tag added", … (header X-Webhook-Event on some accounts)
export const PAID_EVENTS = new Set([
  "payment.succeeded",
  "invoice.paid",
  "subscription.renewed",
  "subscription.payment.succeeded",
  "customer.sale.completed",
  "sale.completed",
  "new.sale",
  "sale.new",
  "order.completed",
  "order.paid",
]);
export const FAILED_EVENTS = new Set([
  "payment.failed",
  "invoice.failed",
  "subscription.payment.failed",
  "sale.payment.failed",
  "customer.sale.failed",
]);
export const CANCELLED_EVENTS = new Set([
  "subscription.cancelled",
  "subscription.canceled",
  "customer.subscription.deleted",
  "sale.canceled",
  "sale.cancelled",
  "customer.sale.canceled",
  "customer.sale.cancelled",
]);
export const TAG_ADDED_EVENTS = new Set(["contact.tag.added", "tag.added", "customer.tag.added"]);

export type EventKind = "paid" | "failed" | "cancelled" | "other";

export function normaliseEvent(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "");
}

export function pickString(obj: unknown, ...paths: string[][]): string | null {
  if (!obj || typeof obj !== "object") return null;
  for (const path of paths) {
    let cur: unknown = obj;
    let ok = true;
    for (const seg of path) {
      if (cur && typeof cur === "object" && seg in cur) {
        cur = (cur as Record<string, unknown>)[seg];
      } else {
        ok = false;
        break;
      }
    }
    if (ok && typeof cur === "string" && cur.length > 0) return cur;
  }
  return null;
}

// Finds the price option name anywhere in the payload: any object
// under a key that looks like a price plan / offer with a "name".
// "UnyBase Premium - Yearly" is how plan and cycle reach us when both
// options live on the same order form.
export function findPricePlanName(obj: unknown, depth = 0): string | null {
  if (!obj || typeof obj !== "object" || depth > 6) return null;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (/price.?plan|offer/i.test(k) && v && typeof v === "object") {
      const name = (v as Record<string, unknown>).name;
      if (typeof name === "string" && name.trim()) return name;
    }
  }
  for (const v of Object.values(obj as Record<string, unknown>)) {
    const hit = findPricePlanName(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** The price option (or funnel step) name a sale came in under, if any. */
export function pricePlanLabel(payload: unknown): string | null {
  return (
    findPricePlanName(payload) ??
    pickString(payload, ["data", "funnel_step", "name"], ["funnel_step", "name"])
  );
}

/** The tag a "Contact tag added" event is about. */
export function tagNameOf(payload: unknown): string | null {
  return pickString(payload, ["data", "tag", "name"], ["tag", "name"], ["data", "tag_name"]);
}

/**
 * What an event means for the account it belongs to. "Contact tag
 * added" with a paid tag counts as a payment: that is what a systeme.io
 * rule "New sale -> add tag unybase-customer" sends.
 */
export function classifyEvent(eventType: string, payload: unknown): EventKind {
  if (PAID_EVENTS.has(eventType)) return "paid";
  if (TAG_ADDED_EVENTS.has(eventType)) {
    const tag = tagNameOf(payload)?.toLowerCase();
    if (tag && PAID_TAGS.map((t) => t.toLowerCase()).includes(tag)) return "paid";
    return "other";
  }
  if (FAILED_EVENTS.has(eventType)) return "failed";
  if (CANCELLED_EVENTS.has(eventType)) return "cancelled";
  return "other";
}

/** Plan and billing cycle as far as the event says. */
export function planOfEvent(payload: unknown): { plan: PlanId | null; cycle: Cycle | null } {
  return inferPlanFromText(pricePlanLabel(payload));
}

/**
 * The same, for events that arrived before anyone could match them:
 * only sale events count. A tag on a contact proves nothing on its own
 * (UnyBase and people add tags too); for those, systeme.io itself is
 * asked about the contact's subscriptions instead (systemeSync).
 */
export function classifyWaitingEvent(eventType: string, payload: unknown): EventKind {
  if (TAG_ADDED_EVENTS.has(eventType)) return "other";
  return classifyProductEvent(eventType, payload);
}

/**
 * A sale event for another Unywebs product (its price plan isn't named
 * UnyBase). One systeme.io account sells several products and sends
 * all their sales to the same webhooks; only UnyBase's count here. An
 * event with no price plan at all is kept, as before.
 */
export function isOtherProductEvent(payload: unknown): boolean {
  const label = pricePlanLabel(payload);
  return Boolean(label) && !isUnyBasePlanName(label);
}

/** classifyEvent, ignoring other products' sales. */
export function classifyProductEvent(eventType: string, payload: unknown): EventKind {
  if (isOtherProductEvent(payload)) return "other";
  return classifyEvent(eventType, payload);
}

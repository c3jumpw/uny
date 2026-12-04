import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { contactPaidTag, planFromTags, systemeConfigured } from "@/lib/systeme";
import { markPaid } from "@/lib/billing";
import { claimWaitingPayments } from "@/lib/paymentMatching";
import { syncAccountWithSysteme } from "@/lib/systemeSync";
import { getAccess } from "@/lib/access";

// "I've already paid — check again".
//
// 1. Has the webhook already activated the account? Then done.
// 2. Is a payment waiting under this email from before the account
//    existed? Attach it.
// 3. Otherwise ask systeme.io for this email's UnyBase subscriptions
//    (falling back to the paid tag on the contact) and activate if one
//    is running.
// The answer distinguishes "not paid yet" from "couldn't check", so
// the page never tells someone who paid that they haven't.
export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const access = await getAccess(supabase, user);
  if (access.status?.subscription_state === "active" || access.reason === "exempt") {
    return NextResponse.json({ paid: true, checked: true });
  }

  if (hasServiceRole()) {
    const matched = await claimWaitingPayments(serviceClient(), user);
    if (matched.applied === "paid") return NextResponse.json({ paid: true, checked: true });
  }

  if (!systemeConfigured() || !hasServiceRole() || !user.email_confirmed_at) {
    return NextResponse.json({
      paid: false,
      checked: false,
      message:
        "Payment hasn't been confirmed yet. Confirmations usually arrive within a minute or two of checkout.",
    });
  }

  // The contact's UnyBase subscriptions in systeme.io.
  const sync = await syncAccountWithSysteme(serviceClient(), {
    userId: user.id,
    email: user.email,
    row: access.status,
  });
  if (sync.action === "activated") return NextResponse.json({ paid: true, checked: true });

  // Fallback: the paid tag, when subscriptions couldn't be read or none
  // is named UnyBase. Not after a cancellation: the old customer tag
  // may still be on the contact.
  const wasCancelled = access.status?.subscription_state === "cancelled";
  const r =
    (sync.action === "unchecked" || sync.subscriptions === 0) && !wasCancelled
      ? await contactPaidTag(user.email, user.id)
      : { checked: sync.action !== "unchecked", paid: false, tags: [] as string[] };
  if (r.paid) {
    await markPaid(serviceClient(), {
      userId: user.id,
      email: user.email,
      plan: planFromTags(r.tags),
      source: "pull_check",
    });
    return NextResponse.json({ paid: true, checked: true });
  }

  return NextResponse.json({
    paid: false,
    checked: r.checked,
    message: r.checked
      ? `We can't see a payment for ${user.email} yet. If you just paid, give it a minute and check again.`
      : "We couldn't reach the payment system just now. Try again in a minute.",
  });
}

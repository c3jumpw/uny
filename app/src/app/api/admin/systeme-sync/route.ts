import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getUserRole } from "@/lib/admin";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { addTag, systemeConfigured, SIGNUP_TAG, CUSTOMER_TAG } from "@/lib/systeme";
import { syncAccountWithSysteme } from "@/lib/systemeSync";

export const maxDuration = 300;

// Super admin: bring UnyBase and systeme.io in line, the same check the
// nightly sweep runs.
//   - each account's UnyBase subscriptions in systeme.io: a running one
//     activates, a failed charge marks lapsed, an ended one cancels
//     (14-day access window); see src/lib/systemeSync.ts
//   - paying accounts without the customer tag -> tag them
//   - unpaid accounts without the signup tag   -> tag them
// Billing-exempt (internal) and staff accounts are left out.
export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (getUserRole(user.email) !== "super_admin") {
    return NextResponse.json({ error: "Super admin only." }, { status: 403 });
  }
  if (!systemeConfigured()) return NextResponse.json({ error: "SYSTEME_API_KEY is not set." }, { status: 400 });
  if (!hasServiceRole()) return NextResponse.json({ error: "Service role not configured." }, { status: 500 });

  const service = serviceClient();
  const { data } = await service.from("subscription_status").select("*").eq("billing_exempt", false);
  const rows = (data as Array<Record<string, unknown>> | null) ?? [];
  const out = {
    tagged_signup: 0,
    tagged_customer: 0,
    activated: 0,
    recovered: 0,
    payment_failed: 0,
    cancelled: 0,
    unchecked: 0,
    failed: 0,
  };
  const now = new Date().toISOString();

  for (const r of rows) {
    const userId = r.user_id as string;
    const { data: info } = await service.rpc("auth_user_summary", { p_user: userId });
    const who = ((info as Array<{ email: string | null; email_confirmed_at: string | null }> | null) ?? [])[0];
    const email = who?.email ?? null;
    if (!email) continue;
    // Staff accounts are not prospects or customers.
    if (getUserRole(email) !== "client") continue;

    if (who?.email_confirmed_at) {
      const sync = await syncAccountWithSysteme(service, {
        userId,
        email,
        row: r as { subscription_state: string; last_payment_failed_at?: string | null; billing_exempt?: boolean | null },
      });
      if (sync.action === "activated") out.activated += 1;
      else if (sync.action === "recovered") out.recovered += 1;
      else if (sync.action === "payment_failed") out.payment_failed += 1;
      else if (sync.action === "cancelled") out.cancelled += 1;
      else if (sync.action === "unchecked") out.unchecked += 1;
      if (sync.action === "activated" || sync.action === "recovered") continue; // markPaid tagged them
    }

    const { data: fresh } = await service
      .from("subscription_status")
      .select("subscription_state, last_payment_at, systeme_customer_tagged_at, systeme_signup_tagged_at")
      .eq("user_id", userId)
      .maybeSingle();
    const s = (fresh as Record<string, unknown> | null) ?? r;
    const paying = s.subscription_state === "active" || s.subscription_state === "lapsed";
    if (paying && !s.systeme_customer_tagged_at) {
      const t = await addTag(email, CUSTOMER_TAG, userId);
      if (t.ok) {
        out.tagged_customer += 1;
        await service.from("subscription_status").update({ systeme_customer_tagged_at: now }).eq("user_id", userId);
      } else out.failed += 1;
    }
    if (!paying && !s.last_payment_at && !s.systeme_signup_tagged_at) {
      const t = await addTag(email, SIGNUP_TAG, userId);
      if (t.ok) {
        out.tagged_signup += 1;
        await service.from("subscription_status").update({ systeme_signup_tagged_at: now }).eq("user_id", userId);
      } else out.failed += 1;
    }
  }

  await supabase.from("admin_actions").insert({
    admin_user_id: user.id,
    admin_email: user.email ?? "unknown",
    action_type: "systeme_sync",
    notes: `activated ${out.activated}, recovered ${out.recovered}, payment failed ${out.payment_failed}, cancelled ${out.cancelled}, signup tags ${out.tagged_signup}, customer tags ${out.tagged_customer}${out.unchecked ? `, couldn't check ${out.unchecked}` : ""}`,
    metadata: out,
  });

  return NextResponse.json(out);
}

import { createClient } from "@supabase/supabase-js";

// Outbound email.
//
// Provider: Resend over plain fetch — no SDK dependency, since one
// POST is the whole integration surface.
//
// Every send is recorded in public.notifications BEFORE the provider
// call, with a unique dedupe_key. That gives us two things:
//
//  1. An audit trail. "Did we actually warn the client before we cut
//     them off?" is answerable from the database, not from memory.
//  2. Idempotency. The scheduled sweep can run twice (cron retries,
//     overlapping invocations) without double-sending, because the
//     second insert collides on dedupe_key and we bail.
//
// If RESEND_API_KEY is not set the send is recorded as
// 'skipped_no_provider' rather than failing. The app stays fully
// functional without email configured; you just get a queue you can
// inspect later.

const FROM = process.env.EMAIL_FROM || "UnyBase <noreply@unywebs.com>";
const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "https://unybase.unywebs.com";
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || "support@unywebs.com";

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
}

// ---------------------------------------------------------------
// Branded shell
// ---------------------------------------------------------------

function shell(opts: {
  heading: string;
  body: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}): string {
  const { heading, body, ctaLabel, ctaUrl, footerNote } = opts;
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#0a1220;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0a1220;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#0e1829;border:1px solid #1e2b40;border-radius:12px;overflow:hidden;">
        <tr><td style="padding:28px 32px 0;">
          <div style="font-size:20px;font-weight:700;letter-spacing:-0.01em;">
            <span style="color:#e8eef7;">uny</span><span style="color:#5aa9e6;">base</span>
          </div>
        </td></tr>
        <tr><td style="padding:20px 32px 0;">
          <h1 style="margin:0 0 12px;color:#e8eef7;font-size:20px;font-weight:600;line-height:1.3;">${heading}</h1>
          <div style="color:#9fb0c7;font-size:15px;line-height:1.6;">${body}</div>
        </td></tr>
        ${
          ctaLabel && ctaUrl
            ? `<tr><td style="padding:24px 32px 0;">
                 <a href="${ctaUrl}" style="display:inline-block;background:#f2a93b;color:#1a1204;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px;">${ctaLabel}</a>
               </td></tr>`
            : ""
        }
        <tr><td style="padding:28px 32px 28px;">
          <div style="border-top:1px solid #1e2b40;padding-top:16px;color:#6b7d94;font-size:13px;line-height:1.5;">
            ${footerNote ? `${footerNote}<br><br>` : ""}
            Questions? Reply to this email, or write to
            <a href="mailto:${SUPPORT_EMAIL}" style="color:#5aa9e6;text-decoration:none;">${SUPPORT_EMAIL}</a>
            &mdash; both reach the same place.
          </div>
        </td></tr>
      </table>
      <div style="max-width:560px;margin:16px auto 0;color:#4a5a70;font-size:12px;text-align:center;">
        UnyBase &mdash; managed backend for web and mobile apps
      </div>
    </td></tr>
  </table>
</body></html>`;
}

// ---------------------------------------------------------------
// Templates
// ---------------------------------------------------------------

export type TemplateName =
  | "welcome"
  | "plan_not_selected"
  | "payment_failed_client"
  | "payment_failed_admin"
  | "cutoff"
  | "restore"
  | "credential_expiring"
  | "credential_failed"
  | "imported_client"
  | "grant_granted"
  | "grant_revoked"
  | "vault_shared"
  | "domain_expiring"
  | "finish_checkout"
  | "payment_confirmed"
  | "trial_granted"
  | "trial_ending_soon"
  | "trial_ending_client"
  | "trial_ended_client"
  | "site_paused"
  | "site_restored"
  | "payment_unmatched_client"
  | "payment_unmatched_admin"
  | "subscription_cancelled_client"
  | "subscription_cancelled_admin"
  | "integration_request_received"
  | "integration_request_admin"
  | "integration_request_update";

type Built = { subject: string; html: string };

// For values that come from outside (webhook payloads).
function esc(v: string | undefined): string {
  return (v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function buildTemplate(
  name: TemplateName,
  vars: Record<string, string>
): Built {
  switch (name) {
    case "welcome":
      return {
        subject: "Welcome to UnyBase",
        html: shell({
          heading: "Your UnyBase account is ready",
          body: `<p style="margin:0 0 12px;">Thanks for signing up. Your workspace is live and you can sign in any time.</p>
                 <p style="margin:0;">We'll be in touch shortly to help you connect your first app. If you'd rather get moving now, your dashboard has everything you need to start, and ${SUPPORT_EMAIL} reaches us any time.</p>`,
          ctaLabel: "Open your dashboard",
          ctaUrl: `${APP_URL}/dashboard`,
        }),
      };

    case "plan_not_selected":
      return {
        subject: "Finish setting up your UnyBase workspace",
        html: shell({
          heading: "You're one step away",
          body: `<p style="margin:0 0 12px;">You created a UnyBase account${
            vars.daysAgo ? ` ${vars.daysAgo} days ago` : ""
          } but haven't chosen a plan yet, so your workspace isn't active.</p>
                 <p style="margin:0;">Picking a plan takes about a minute and activates everything straight away.</p>`,
          ctaLabel: "Log in and choose a plan",
          ctaUrl: `${APP_URL}/login?next=/plans`,
          footerNote:
            "Not ready yet? No problem — your account stays put and nothing expires.",
        }),
      };

    case "payment_failed_client":
      return {
        subject: "We couldn't process your UnyBase payment",
        html: shell({
          heading: "Your last payment didn't go through",
          body: `<p style="margin:0 0 12px;">We tried to process your UnyBase subscription and the payment was declined.</p>
                 <p style="margin:0 0 12px;">Nothing has changed on your account yet &mdash; your workspace and integrations are still running. We wanted to flag it early so you have time to sort it out.</p>
                 <p style="margin:0;">Updating your payment method usually resolves it immediately.</p>`,
          ctaLabel: "Update payment details",
          ctaUrl: vars.billingUrl || `${APP_URL}/dashboard`,
          footerNote:
            `If you think this is a mistake, email ${SUPPORT_EMAIL} and a human will look into it.`,
        }),
      };

    case "subscription_cancelled_client":
      return {
        subject: "Your UnyBase subscription is cancelled",
        html: shell({
          heading: "Your subscription is cancelled",
          body: `<p style="margin:0 0 12px;">We've received your cancellation, so you won't be charged again.</p>
                 ${
                   vars.until
                     ? `<p style="margin:0 0 12px;">You can keep using your dashboard until <strong style="color:#e8eef7;">${esc(vars.until)}</strong>. After that, logging in takes you to the plan page.</p>`
                     : ""
                 }
                 <p style="margin:0 0 12px;">Nothing you added is deleted. Your credentials, domains and history stay put, and everything switches straight back on if you choose a plan again.</p>
                 <p style="margin:0;">Cancelled by mistake, or something we could have done better? Just reply to this email.</p>`,
          ctaLabel: "Resubscribe",
          ctaUrl: `${APP_URL}/plans`,
        }),
      };

    case "subscription_cancelled_admin":
      return {
        subject: `Cancelled: ${vars.clientEmail ?? "a client"}`,
        html: shell({
          heading: "A client cancelled their subscription",
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${esc(vars.clientEmail) || "A client"}</strong> cancelled (or was refunded) in systeme.io.</p>
                 <p style="margin:0 0 12px;">${
                   vars.until
                     ? `They keep their dashboard until <strong style="color:#e8eef7;">${esc(vars.until)}</strong>, then see the plan picker.`
                     : "They hadn't been using a paid plan, so nothing changes for them."
                 } Their client sites and automations are not touched; cutting those off is still your call on the Subscriptions page.</p>`,
          ctaLabel: "Open Subscriptions",
          ctaUrl: `${APP_URL}/admin`,
        }),
      };

    case "payment_unmatched_client": {
      const plan = vars.planName ? ` for the <strong style="color:#e8eef7;">${esc(vars.planName)}</strong> plan` : "";
      const q = vars.plan === "basic" || vars.plan === "premium" ? `?plan=${vars.plan}` : "";
      return {
        subject: "Thanks for your payment — one step to open UnyBase",
        html: shell({
          heading: "Payment received. Now create your account.",
          body: `<p style="margin:0 0 12px;">Thanks &mdash; we received your payment${plan}. There's no UnyBase account for this email address yet, so there's one quick step left.</p>
                 <ol style="margin:0 0 12px;padding-left:20px;">
                   <li style="margin-bottom:6px;">Create your account with <strong style="color:#e8eef7;">${esc(vars.email)}</strong> (the email you paid with).</li>
                   <li style="margin-bottom:6px;">Confirm your email from the message we send you.</li>
                   <li>Log in. Your payment is linked automatically and your dashboard opens.</li>
                 </ol>
                 <p style="margin:0;">Already have a UnyBase account under a different email? Just reply and tell us which one, and we'll link the payment to it.</p>`,
          ctaLabel: "Create your account",
          ctaUrl: `${APP_URL}/signup${q}`,
        }),
      };
    }

    case "payment_unmatched_admin":
      return {
        subject: `Payment with no matching account: ${vars.clientEmail ?? "unknown"}`,
        html: shell({
          heading: "A payment arrived for an email with no UnyBase account",
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${esc(vars.clientEmail) || "Unknown"}</strong> paid${
            vars.planName ? ` (${esc(vars.planName)})` : ""
          }, but no UnyBase account uses that email.</p>
                 <p style="margin:0 0 12px;">We emailed them to create their account with that address; it links by itself when they do. If they already have an account under a different email, link the payment to it from <strong style="color:#e8eef7;">Subscriptions &rarr; Unmatched payments</strong>.</p>
                 <p style="margin:0;">Nothing else happens until then.</p>`,
          ctaLabel: "Open Unmatched payments",
          ctaUrl: `${APP_URL}/admin#unmatched`,
        }),
      };

    case "payment_failed_admin":
      return {
        subject: `Payment failed: ${vars.clientEmail ?? "a client"}`,
        html: shell({
          heading: "A client payment failed",
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${
            vars.clientEmail ?? "Unknown"
          }</strong> had a payment decline.</p>
                 <p style="margin:0 0 12px;">Their account is now marked <strong style="color:#e8eef7;">lapsed</strong>. Automations are still running &mdash; nothing was cut off automatically.</p>
                 <p style="margin:0;">The admin dashboard tracks how long they've been lapsed and will flag when a cutoff is worth considering.</p>`,
          ctaLabel: "Open admin dashboard",
          ctaUrl: `${APP_URL}/admin`,
        }),
      };

    case "cutoff":
      return {
        subject: "Your UnyBase automations have been paused",
        html: shell({
          heading: "Your automations are paused",
          body: `<p style="margin:0 0 12px;">We've paused the automations on your UnyBase workspace and your API key has been deactivated.</p>
                 <p style="margin:0 0 12px;">This is because your subscription payment hasn't gone through${
                   vars.daysLapsed
                     ? ` for ${vars.daysLapsed} days`
                     : ""
                 }.</p>
                 ${
                   vars.reason
                     ? `<p style="margin:0 0 12px;padding:12px 14px;background:#131f33;border-left:3px solid #f2a93b;border-radius:4px;color:#c8d6e8;"><strong style="color:#e8eef7;">Note:</strong> ${vars.reason}</p>`
                     : ""
                 }
                 <p style="margin:0;">Your data is safe and nothing has been deleted. Once payment is resolved we'll restore everything &mdash; your existing API key will start working again, so you won't need to change any code.</p>`,
          ctaLabel: "Resolve payment",
          ctaUrl: vars.billingUrl || `${APP_URL}/dashboard`,
          footerNote: `If you believe this was done in error, email ${SUPPORT_EMAIL} and we'll restore your access right away.`,
        }),
      };

    case "site_paused": {
      const where = vars.domain ? ` (${vars.domain})` : "";
      return {
        subject: `${vars.siteName || "Your app"} has been paused`,
        html: shell({
          heading: `${vars.siteName || "Your app"} is paused`,
          body: `<p style="margin:0 0 12px;">We've paused <strong style="color:#e8eef7;">${vars.siteName || "your app"}</strong>${where}. Visitors now see a &ldquo;temporarily unavailable&rdquo; page instead of the app.</p>
                 ${
                   vars.reason
                     ? `<p style="margin:0 0 12px;padding:12px 14px;background:#131f33;border-left:3px solid #f2a93b;border-radius:4px;color:#c8d6e8;"><strong style="color:#e8eef7;">Note:</strong> ${vars.reason}</p>`
                     : ""
                 }
                 <p style="margin:0 0 12px;">Nothing has been deleted. Your data, accounts and records are exactly as they were, and webhooks and scheduled jobs keep running in the background.</p>
                 <p style="margin:0;">Once the account is settled we switch it back on, and the app returns within about a minute. No changes are needed on your side.</p>`,
          ctaLabel: "Contact us",
          ctaUrl: `mailto:${SUPPORT_EMAIL}`,
          footerNote: `If you believe this was done in error, reply to this email and we'll look at it right away.`,
        }),
      };
    }

    case "site_restored":
      return {
        subject: `${vars.siteName || "Your app"} is back online`,
        html: shell({
          heading: `${vars.siteName || "Your app"} is back online`,
          body: `<p style="margin:0 0 12px;">We've switched <strong style="color:#e8eef7;">${vars.siteName || "your app"}</strong>${vars.domain ? ` (${vars.domain})` : ""} back on. Visitors will see it again within about a minute.</p>
                 <p style="margin:0;">Everything is as you left it. No changes are needed on your side.</p>`,
          footerNote: "Thanks for sorting that out.",
        }),
      };

    case "restore":
      return {
        subject: "Your UnyBase automations are back on",
        html: shell({
          heading: "You're back up and running",
          body: `<p style="margin:0 0 12px;">Your UnyBase automations have been restored and your API key is active again.</p>
                 <p style="margin:0;">Your original key was reactivated rather than replaced, so any integrations you already have in place will pick straight back up. No code changes needed.</p>`,
          ctaLabel: "Open your dashboard",
          ctaUrl: `${APP_URL}/dashboard`,
          footerNote: "Thanks for sorting that out.",
        }),
      };

    case "credential_expiring":
      return {
        subject: `Credential expiring: ${vars.integrationName ?? "an integration"}`,
        html: shell({
          heading: "A credential is about to expire",
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${
            vars.integrationName ?? "An integration"
          }</strong> expires ${vars.whenPhrase ?? "soon"}.</p>
                 ${
                   vars.accountIdentifier
                     ? `<p style="margin:0 0 12px;">Account: <strong style="color:#e8eef7;">${vars.accountIdentifier}</strong>${
                         vars.ownership
                           ? ` (${vars.ownership})`
                           : ""
                       }</p>`
                     : ""
                 }
                 <p style="margin:0;">Rotating it before the deadline avoids the silent breakage that happens when a token dies mid-deploy.</p>`,
          ctaLabel: "Open the vault",
          ctaUrl: `${APP_URL}/dashboard/vault`,
        }),
      };

    case "credential_failed":
      return {
        subject: `Integration check failed: ${vars.integrationName ?? "an integration"}`,
        html: shell({
          heading: "An integration stopped responding",
          body: `<p style="margin:0 0 12px;">Our scheduled check on <strong style="color:#e8eef7;">${
            vars.integrationName ?? "an integration"
          }</strong> failed.</p>
                 ${
                   vars.detail
                     ? `<p style="margin:0 0 12px;padding:12px 14px;background:#131f33;border-left:3px solid #ff8080;border-radius:4px;color:#c8d6e8;font-family:ui-monospace,Menlo,monospace;font-size:13px;">${vars.detail}</p>`
                     : ""
                 }
                 <p style="margin:0;">If the credential was revoked or rotated on the provider's side, updating it in the vault will clear this.</p>`,
          ctaLabel: "Open the vault",
          ctaUrl: `${APP_URL}/dashboard/vault`,
        }),
      };

    case "imported_client":
      return {
        subject: "Your UnyBase account is ready",
        html: shell({
          heading: "We've set up your UnyBase account",
          body: `<p style="margin:0 0 12px;">Your UnyBase workspace is live and linked to your existing subscription &mdash; there's nothing to pay and nothing to re-enter.</p>
                 <p style="margin:0;">Set a password using the button below and you're in.</p>`,
          ctaLabel: "Set your password",
          ctaUrl: vars.setPasswordUrl || `${APP_URL}/login`,
          footerNote:
            "This link is single-use. If it's expired by the time you click it, use the 'forgot password' option on the login page.",
        }),
      };

    case "grant_granted":
      return {
        subject: `You've been granted access to a UnyBase workspace`,
        html: shell({
          heading: "New workspace access",
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${
            vars.ownerEmail ?? "A client"
          }</strong> has granted you technical admin access to their UnyBase workspace.</p>
                 ${
                   vars.expiresPhrase
                     ? `<p style="margin:0 0 12px;">This access ${vars.expiresPhrase}.</p>`
                     : ""
                 }
                 <p style="margin:0;">You can now see their subscription status and integrations from the admin dashboard.</p>`,
          ctaLabel: "Open admin dashboard",
          ctaUrl: `${APP_URL}/admin`,
        }),
      };

    case "domain_expiring":
      return {
        subject: `Domain renewal due: ${vars.domainName ?? "a domain"}`,
        html: shell({
          heading: `${vars.whatExpires ?? "A domain"} expires ${vars.whenPhrase ?? "soon"}`,
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${
            vars.domainName ?? "A domain"
          }</strong> ${
            vars.isSsl === "true" ? "has an SSL certificate that expires" : "expires"
          } ${vars.whenPhrase ?? "soon"}.</p>
                 ${
                   vars.registrar
                     ? `<p style="margin:0 0 12px;">Registrar: <strong style="color:#e8eef7;">${vars.registrar}</strong>${
                         vars.registrarAccount ? ` (${vars.registrarAccount})` : ""
                       }</p>`
                     : ""
                 }
                 ${
                   vars.autoRenew === "false"
                     ? `<p style="margin:0 0 12px;padding:12px 14px;background:#131f33;border-left:3px solid #ff8080;border-radius:4px;color:#c8d6e8;">Auto-renew is switched off for this domain, so it will not renew on its own.</p>`
                     : `<p style="margin:0 0 12px;">Auto-renew is on, so this should renew by itself &mdash; worth confirming the payment method on file is still valid.</p>`
                 }
                 <p style="margin:0;">An expired domain takes the whole site down, not just one feature.</p>`,
          ctaLabel: "Open domains",
          ctaUrl: `${APP_URL}/dashboard/domains`,
        }),
      };

    case "vault_shared":
      return {
        subject: `${vars.ownerEmail ?? "A UnyBase workspace"} shared credentials with you`,
        html: shell({
          heading: "Credentials shared with you",
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${
            vars.ownerEmail ?? "A UnyBase workspace"
          }</strong> has given you access to ${
            vars.scopeLabel ?? "some credentials"
          } in their UnyBase vault.</p>
                 ${
                   vars.expiresPhrase
                     ? `<p style="margin:0 0 12px;">${vars.expiresPhrase}</p>`
                     : ""
                 }
                 <p style="margin:0;">Sign in to view them. If you don't have a UnyBase account yet, create one with this email address and the shared credentials will be waiting.</p>`,
          ctaLabel: "Open the vault",
          ctaUrl: `${APP_URL}/dashboard/vault`,
        }),
      };

    case "finish_checkout": {
      const plan = vars.planName ? `the <strong style="color:#e8eef7;">${vars.planName}</strong> plan` : "a plan";
      const final = vars.step === "3";
      return {
        subject: final
          ? "Your UnyBase workspace is still waiting for you"
          : "Finish activating your UnyBase workspace",
        html: shell({
          heading: final ? "Still want your workspace?" : "One step left: checkout",
          body: `<p style="margin:0 0 12px;">You created your UnyBase account${
            vars.daysAgo ? ` ${vars.daysAgo} day${vars.daysAgo === "1" ? "" : "s"} ago` : ""
          } and picked ${plan}${vars.cycleLabel ? ` (${vars.cycleLabel})` : ""}, but checkout wasn't completed, so the workspace isn't active yet.</p>
                 <ol style="margin:0 0 12px;padding-left:20px;">
                   <li style="margin-bottom:6px;">Log in with the email and password you signed up with.</li>
                   <li style="margin-bottom:6px;">Confirm your plan and choose monthly or yearly billing.</li>
                   <li>Complete checkout using <strong style="color:#e8eef7;">this same email address</strong> &mdash; that's how we match the payment to your account.</li>
                 </ol>
                 <p style="margin:0;">Your dashboard opens as soon as the payment is confirmed.</p>`,
          ctaLabel: "Log in and finish checkout",
          ctaUrl: `${APP_URL}/login?next=/plans`,
          footerNote: final
            ? "This is the last reminder we'll send. Your account stays put if you come back later."
            : "Already paid? Log in and press \"I've already paid\" &mdash; we'll check again straight away.",
        }),
      };
    }

    case "payment_confirmed":
      return {
        subject: "Payment confirmed — your UnyBase workspace is live",
        html: shell({
          heading: "You're in. Here's where to start.",
          body: `<p style="margin:0 0 12px;">Thanks &mdash; your payment${
            vars.planName ? ` for the <strong style="color:#e8eef7;">${vars.planName}</strong> plan` : ""
          } is confirmed and your workspace is active.</p>
                 <p style="margin:0 0 8px;">Three things worth doing in your first ten minutes:</p>
                 <ol style="margin:0 0 12px;padding-left:20px;">
                   <li style="margin-bottom:6px;"><strong style="color:#e8eef7;">Add your first credential</strong> to the vault &mdash; we start health-checking it immediately.</li>
                   <li style="margin-bottom:6px;"><strong style="color:#e8eef7;">Add your domains</strong> so renewals and SSL expiry are tracked.</li>
                   <li><strong style="color:#e8eef7;">Invite your developer</strong> or share specific credentials with them.</li>
                 </ol>
                 <p style="margin:0 0 12px;">We'll email you before anything expires or stops responding.</p>
                 <p style="margin:0;">New to UnyBase? <a href="${APP_URL}/guide" style="color:#5aa9e6;text-decoration:none;">The visual guide</a> walks through every page with screenshots.</p>`,
          ctaLabel: "Open your dashboard",
          ctaUrl: `${APP_URL}/dashboard`,
        }),
      };

    case "trial_granted":
      return {
        subject: "You've got full access to UnyBase",
        html: shell({
          heading: "Your UnyBase trial is active",
          body: `<p style="margin:0 0 12px;">We've switched on full access to your UnyBase workspace until <strong style="color:#e8eef7;">${
            vars.endsOn ?? "the end of your trial"
          }</strong>. There's nothing to pay and no card needed.</p>
                 ${
                   vars.note
                     ? `<p style="margin:0 0 12px;padding:12px 14px;background:#131f33;border-left:3px solid #5aa9e6;border-radius:4px;color:#c8d6e8;">${vars.note}</p>`
                     : ""
                 }
                 <p style="margin:0;">Log in with the email and password you signed up with. Before the trial ends we'll remind you, and you can choose a plan any time from your dashboard.</p>`,
          ctaLabel: "Log in to your workspace",
          ctaUrl: `${APP_URL}/login?next=/dashboard`,
          footerNote: "Forgot your password? Use 'Forgot password?' on the login page.",
        }),
      };

    case "trial_ending_client":
      return {
        subject: `Your UnyBase trial ends ${vars.whenPhrase ?? "soon"}`,
        html: shell({
          heading: `Your trial ends ${vars.whenPhrase ?? "soon"}`,
          body: `<p style="margin:0 0 12px;">Your UnyBase trial runs until <strong style="color:#e8eef7;">${
            vars.endsOn ?? "soon"
          }</strong>.</p>
                 <p style="margin:0 0 12px;">To keep using your dashboard after that, choose a plan and complete checkout with this email address. Everything you've added stays exactly where it is.</p>
                 <p style="margin:0;">Need more time? Just reply to this email.</p>`,
          ctaLabel: "Choose a plan",
          ctaUrl: `${APP_URL}/login?next=/plans`,
        }),
      };

    case "trial_ended_client":
      return {
        subject: "Your UnyBase trial has ended",
        html: shell({
          heading: "Your trial has ended",
          body: `<p style="margin:0 0 12px;">Your UnyBase trial finished on <strong style="color:#e8eef7;">${
            vars.endsOn ?? "today"
          }</strong>. Nothing has been deleted &mdash; your credentials, domains and notes are all still there.</p>
                 <p style="margin:0;">Choose a plan to pick up where you left off. Checkout takes about a minute.</p>`,
          ctaLabel: "Choose a plan",
          ctaUrl: `${APP_URL}/login?next=/plans`,
          footerNote: "Want to talk it through first? Reply to this email.",
        }),
      };

    case "trial_ending_soon":
      return {
        subject: `Trial ending: ${vars.clientEmail ?? "a prospect"} (${vars.whenPhrase ?? "soon"})`,
        html: shell({
          heading: "A trial is about to end",
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${
            vars.clientEmail ?? "A prospect"
          }</strong>'s trial ends ${vars.whenPhrase ?? "soon"} (${vars.endsOn ?? ""}).</p>
                 ${
                   vars.note
                     ? `<p style="margin:0 0 12px;">Note: ${vars.note}</p>`
                     : ""
                 }
                 <p style="margin:0;">When it ends they'll be asked to choose a plan at login. Extend it, mark it converted, or follow up from the admin dashboard.</p>`,
          ctaLabel: "Open admin dashboard",
          ctaUrl: `${APP_URL}/admin`,
        }),
      };

    case "integration_request_received":
      return {
        subject: `Request received: ${vars.service ?? "an integration"}`,
        html: shell({
          heading: "We got your integration request",
          body: `<p style="margin:0 0 12px;">You asked for <strong style="color:#e8eef7;">${esc(vars.service)}</strong> (${vars.access === "write" ? "reads and changes something" : "read-only"}):</p>
                 <p style="margin:0 0 12px;padding:10px 14px;border-left:3px solid #5aa9e6;background:#0a1220;color:#c9d5e4;">${esc(vars.need)}</p>
                 <p style="margin:0;">A super admin will review it. You'll get an email when it's decided, and you can follow it in Admin, Integration requests.</p>`,
          ctaLabel: "See your requests",
          ctaUrl: `${APP_URL}/admin/requests`,
        }),
      };

    case "integration_request_admin":
      return {
        subject: `New integration request: ${vars.service ?? "a service"}`,
        html: shell({
          heading: "A new integration request needs a decision",
          body: `<p style="margin:0 0 12px;"><strong style="color:#e8eef7;">${esc(vars.requester)}</strong> asked for <strong style="color:#e8eef7;">${esc(vars.service)}</strong> (${vars.access === "write" ? "reads and changes something" : "read-only"})${vars.card ? ` from the vault card &ldquo;${esc(vars.card)}&rdquo;` : ""}:</p>
                 <p style="margin:0 0 12px;padding:10px 14px;border-left:3px solid #f2a93b;background:#0a1220;color:#c9d5e4;">${esc(vars.need)}</p>
                 ${vars.docs ? `<p style="margin:0 0 12px;">Docs: <a href="${esc(vars.docs)}" style="color:#5aa9e6;">${esc(vars.docs)}</a></p>` : ""}
                 <p style="margin:0;">Review it, then approve or decline. An approved request comes with a build prompt to paste into Claude.</p>`,
          ctaLabel: "Review the request",
          ctaUrl: `${APP_URL}/admin/requests`,
        }),
      };

    case "integration_request_update": {
      const what: Record<string, string> = {
        reviewing: "is being reviewed",
        approved: "was approved and will be built",
        declined: "was declined",
        built: "is built and ready to use",
      };
      return {
        subject: `${vars.service ?? "Your request"}: ${vars.status === "built" ? "ready to use" : vars.status ?? "updated"}`,
        html: shell({
          heading: `Your ${esc(vars.service)} request ${what[vars.status ?? ""] ?? "was updated"}`,
          body: `<p style="margin:0 0 12px;">You asked for: ${esc(vars.need)}</p>
                 ${vars.note ? `<p style="margin:0 0 12px;padding:10px 14px;border-left:3px solid #5aa9e6;background:#0a1220;color:#c9d5e4;">${esc(vars.note)}</p>` : ""}
                 <p style="margin:0;">${vars.status === "built" ? "Open a vault card's Look up to use it." : `Decided by ${esc(vars.decidedBy)}.`}</p>`,
          ctaLabel: vars.status === "built" ? "Open the vault" : "See your requests",
          ctaUrl: `${APP_URL}${vars.status === "built" ? "/dashboard/vault" : "/admin/requests"}`,
        }),
      };
    }

    case "grant_revoked":
      return {
        subject: "Workspace access revoked",
        html: shell({
          heading: "Access revoked",
          body: `<p style="margin:0;"><strong style="color:#e8eef7;">${
            vars.ownerEmail ?? "A client"
          }</strong> has revoked your technical admin access to their UnyBase workspace. You can no longer see their data.</p>`,
        }),
      };
  }
}

// ---------------------------------------------------------------
// Sender
// ---------------------------------------------------------------

export type SendResult = {
  ok: boolean;
  status: "sent" | "failed" | "skipped_no_provider" | "duplicate";
  detail?: string;
};

export async function sendNotification(opts: {
  to: string;
  toUserId?: string | null;
  template: TemplateName;
  vars?: Record<string, string>;
  /** Supply to make the send idempotent. Same key never sends twice. */
  dedupeKey?: string;
  metadata?: Record<string, unknown>;
}): Promise<SendResult> {
  const { to, toUserId, template, vars = {}, dedupeKey, metadata } = opts;
  const built = buildTemplate(template, vars);
  const supabase = serviceClient();

  // Claim the send first. If dedupeKey collides, someone already did it.
  const { data: row, error: claimError } = await supabase
    .from("notifications")
    .insert({
      recipient_email: to,
      recipient_user_id: toUserId ?? null,
      template,
      subject: built.subject,
      dedupe_key: dedupeKey ?? null,
      status: "pending",
      metadata: metadata ?? null,
    })
    .select("id")
    .single();

  if (claimError) {
    // 23505 = unique_violation on dedupe_key: already handled.
    if (claimError.code === "23505") {
      return { ok: true, status: "duplicate" };
    }
    console.error("[email] could not record notification", claimError);
    return { ok: false, status: "failed", detail: claimError.message };
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    await supabase
      .from("notifications")
      .update({ status: "skipped_no_provider" })
      .eq("id", row.id);
    console.log(
      `[email] no RESEND_API_KEY set — queued "${built.subject}" for ${to} without sending`
    );
    return { ok: true, status: "skipped_no_provider" };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM,
        to: [to],
        // Sends come from a noreply address on the verified domain,
        // but several templates invite a reply ("reply and we'll
        // restore your access"). Without this header those replies
        // would land in an unmonitored mailbox, which is worse than
        // not offering to help at all.
        reply_to: SUPPORT_EMAIL,
        subject: built.subject,
        html: built.html,
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => `${res.status}`);
      await supabase
        .from("notifications")
        .update({ status: "failed", error: errText.slice(0, 500) })
        .eq("id", row.id);
      return { ok: false, status: "failed", detail: errText.slice(0, 200) };
    }

    const body = (await res.json().catch(() => ({}))) as { id?: string };
    await supabase
      .from("notifications")
      .update({
        status: "sent",
        provider_id: body.id ?? null,
        sent_at: new Date().toISOString(),
      })
      .eq("id", row.id);

    return { ok: true, status: "sent" };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unknown";
    await supabase
      .from("notifications")
      .update({ status: "failed", error: msg.slice(0, 500) })
      .eq("id", row.id);
    return { ok: false, status: "failed", detail: msg };
  }
}

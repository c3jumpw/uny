import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/AuthShell";
import { ConnectApproval } from "@/components/ConnectApproval";
import { createClient } from "@/lib/supabase/server";
import { serviceClient, hasServiceRole } from "@/lib/supabase/service";
import { checkAuthorize, pickParams, type AuthorizeParams } from "@/lib/connector/authorize";
import { isConnectorUser } from "@/lib/connector/access";
import { originFromHeaders, redirectWith } from "@/lib/connector/oauth";
import { createCode } from "@/lib/connector/store";

// The approve screen for the UnyBase connector (the OAuth authorization
// endpoint). Claude sends people here; they sign in to UnyBase (the
// middleware sends them to /login and back with the full link), see who
// is asking and what it can do, and approve or deny. Only super admins
// and technical admins can approve.

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect Claude — UnyBase" };

async function approve(formData: FormData) {
  "use server";
  const origin = originFromHeaders(await headers());
  const p = pickParams(formData);
  const db = serviceClient();
  const checked = await checkAuthorize(db, p, origin);
  if (checked.kind === "redirect") redirect(checked.url);
  if (checked.kind !== "ok") redirect(`/connect/claude?${new URLSearchParams(p as Record<string, string>)}`);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/connect/claude?${new URLSearchParams(p as Record<string, string>)}`)}`);
  if (!isConnectorUser(user.email)) {
    redirect(redirectWith(checked.redirectUri, { error: "access_denied", error_description: "Only UnyBase admins can connect.", state: p.state, iss: origin }));
  }
  const code = await createCode(db, {
    client: checked.client,
    userId: user.id,
    redirectUri: checked.redirectUri,
    codeChallenge: checked.challenge,
    scope: checked.scope,
    resource: checked.resource,
  });
  redirect(redirectWith(checked.redirectUri, { code, state: p.state, iss: origin }));
}

async function deny(formData: FormData) {
  "use server";
  const origin = originFromHeaders(await headers());
  const p = pickParams(formData);
  const checked = await checkAuthorize(serviceClient(), p, origin);
  if (checked.kind === "redirect") redirect(checked.url);
  if (checked.kind !== "ok") redirect("/dashboard");
  redirect(redirectWith(checked.redirectUri, { error: "access_denied", error_description: "The person declined.", state: p.state, iss: origin }));
}

export default async function ConnectClaudePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p: AuthorizeParams = pickParams(await searchParams);
  if (!hasServiceRole()) {
    return (
      <AuthShell title="Connect Claude" subtitle="The connector isn't available right now.">
        <p style={{ margin: 0, color: "var(--paper-dim)" }}>UnyBase is missing a server setting. Try again later.</p>
      </AuthShell>
    );
  }
  const origin = originFromHeaders(await headers());
  const checked = await checkAuthorize(serviceClient(), p, origin);
  if (checked.kind === "redirect") redirect(checked.url);
  if (checked.kind === "show") {
    return (
      <AuthShell title="Connect Claude" subtitle="This link can't be used.">
        <p style={{ margin: 0, color: "var(--paper-dim)", lineHeight: 1.6 }}>{checked.message}</p>
      </AuthShell>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/connect/claude?${new URLSearchParams(p as Record<string, string>)}`)}`);

  return (
    <AuthShell title="Connect Claude to UnyBase" subtitle={`Signed in as ${user.email ?? "unknown"}`}>
      <ConnectApproval
        params={p}
        allowed={isConnectorUser(user.email)}
        returnHost={new URL(checked.redirectUri).host}
        loopback={checked.loopback}
        clientName={checked.client.client_name}
        approve={approve}
        deny={deny}
      />
    </AuthShell>
  );
}

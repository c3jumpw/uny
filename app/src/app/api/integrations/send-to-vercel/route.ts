import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getUserRole, canAccessAdmin } from "@/lib/admin";
import { LookupError } from "@/lib/lookups/run";
import { DecryptError, INTEGRATION_COLUMNS, contextFor, logUse, type IntegrationRow } from "@/lib/lookups/service";
import { sendEnvToVercel, targetsLabel, validateSend } from "@/lib/lookups/vercelEnv";

// Send to Vercel: copy a vault credential into a Vercel project's
// environment variable, server to server, after the person confirms on
// the card. Super admins and technical admins only; both credentials
// must come back through RLS (a technical admin needs a grant for each
// client involved). The value never reaches the browser. Logged on both
// cards. The project picks it up on its next deployment; nothing is
// redeployed here.
//
// POST { id, vercelId, projectId, projectName, teamId, key, targets, secret }

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!canAccessAdmin(getUserRole(user.email))) {
    return NextResponse.json({ error: "Only super admins and technical admins can send credentials to Vercel." }, { status: 403 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.id !== "string" || typeof body.vercelId !== "string") {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const { input, error: invalid } = validateSend(body);
  if (!input) return NextResponse.json({ error: invalid }, { status: 400 });
  const projectName = typeof body.projectName === "string" && body.projectName.trim() ? body.projectName.trim().slice(0, 100) : input.projectId;

  const [{ data: src }, { data: ver }] = await Promise.all([
    supabase.from("integrations").select(INTEGRATION_COLUMNS).eq("id", body.id).maybeSingle(),
    supabase.from("integrations").select(INTEGRATION_COLUMNS).eq("id", body.vercelId).maybeSingle(),
  ]);
  const source = src as IntegrationRow | null;
  const vercel = ver as IntegrationRow | null;
  if (!source || !vercel) return NextResponse.json({ error: "not_found_or_forbidden" }, { status: 404 });
  if (vercel.integration_type !== "vercel") return NextResponse.json({ error: "Pick a Vercel token from the vault." }, { status: 400 });

  let value: string | null;
  let token: string | null;
  try {
    value = contextFor(source).credential;
    token = contextFor(vercel).credential;
  } catch (e) {
    return NextResponse.json({ error: e instanceof DecryptError ? e.message : "Couldn't read a credential." }, { status: 500 });
  }
  if (!value) return NextResponse.json({ error: "This card has no credential stored to send." }, { status: 400 });
  if (!token) return NextResponse.json({ error: "The Vercel card has no token stored." }, { status: 400 });

  const actor = { id: user.id, email: user.email ?? "unknown" };
  const what = `${input.key} on Vercel project ${projectName} (${targetsLabel(input.targets)}, ${input.secret ? "Secret" : "Config"})`;
  try {
    await sendEnvToVercel(token, input, value, `Set from the UnyBase vault ("${source.name}") by ${actor.email}`);
  } catch (e) {
    const message = e instanceof LookupError ? e.message : /timed? ?out|abort/i.test(e instanceof Error ? e.message : "") ? "Vercel didn't answer within 15 seconds." : "Couldn't reach Vercel.";
    await logUse(supabase, source.id, actor, "sent_to_vercel", `Sending as ${what} by ${actor.email} failed: ${message}`);
    return NextResponse.json({ error: message }, { status: 502 });
  }
  await logUse(supabase, source.id, actor, "sent_to_vercel", `Sent as ${what} by ${actor.email}, using the Vercel token "${vercel.name}".`);
  if (vercel.id !== source.id) {
    await logUse(supabase, vercel.id, actor, "vercel_env_set", `Used by ${actor.email} to set ${what} from "${source.name}".`);
  }
  return NextResponse.json({ ok: true, key: input.key, project: projectName, targets: input.targets, secret: input.secret });
}

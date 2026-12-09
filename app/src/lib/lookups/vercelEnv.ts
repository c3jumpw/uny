// Send to Vercel: write a vault credential into a Vercel project's
// environment variables, server to server, so the value is never copied
// by hand. This is a write, so it only happens after the person confirms
// on the card, and it is logged on both credentials.
//
// Vercel API: POST /v10/projects/{idOrName}/env?upsert=true[&teamId=]
// with { key, value, type, target, comment }. type "sensitive" is a
// Secret (write-only after saving); "encrypted" is a readable Config
// value. Secrets are allowed in every environment.

import { LookupError } from "./errors";

export const ENV_TARGETS = ["production", "preview", "development"] as const;
export type EnvTarget = (typeof ENV_TARGETS)[number];

export type SendInput = {
  projectId: string;
  teamId: string | null;
  key: string;
  targets: EnvTarget[];
  secret: boolean;
};

export function validateSend(raw: Record<string, unknown>): { input?: SendInput; error?: string } {
  const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  const teamId = typeof raw.teamId === "string" && raw.teamId.trim() ? raw.teamId.trim() : null;
  const key = typeof raw.key === "string" ? raw.key.trim() : "";
  const targets = Array.isArray(raw.targets) ? raw.targets.filter((t): t is EnvTarget => ENV_TARGETS.includes(t as EnvTarget)) : [];
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(projectId)) return { error: "Choose a Vercel project." };
  if (teamId && !/^team_[A-Za-z0-9]{1,64}$/.test(teamId)) return { error: "That team ID doesn't look right." };
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,255}$/.test(key)) {
    return { error: "Variable names use letters, digits and underscores, and can't start with a digit." };
  }
  if (/^VERCEL_/i.test(key)) return { error: "Names starting with VERCEL_ are reserved by Vercel." };
  if (!targets.length) return { error: "Pick at least one environment." };
  return { input: { projectId, teamId, key, targets: Array.from(new Set(targets)), secret: raw.secret !== false } };
}

export function targetsLabel(targets: EnvTarget[]): string {
  const names = { production: "Production", preview: "Preview", development: "Development" } as const;
  return targets.map((t) => names[t]).join(", ");
}

export async function sendEnvToVercel(vercelToken: string, input: SendInput, value: string, comment: string): Promise<void> {
  const q = new URLSearchParams({ upsert: "true" });
  if (input.teamId) q.set("teamId", input.teamId);
  const res = await fetch(`https://api.vercel.com/v10/projects/${encodeURIComponent(input.projectId)}/env?${q}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${vercelToken}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      key: input.key,
      value,
      type: input.secret ? "sensitive" : "encrypted",
      target: input.targets,
      comment: comment.slice(0, 500),
    }),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  // Read only the error fields; the answer can echo the value back.
  let body: { failed?: Array<{ error?: { message?: string; code?: string } }>; error?: { message?: string; code?: string } } = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }
  if (res.status === 401) throw new LookupError("Vercel rejected the token (401). It may have expired; use Check on its card.");
  if (res.status === 403) throw new LookupError(`This Vercel token can't change that project's settings (403)${body.error?.message ? `: ${body.error.message}` : "."}`);
  if (res.status === 404) throw new LookupError("Vercel couldn't find that project with this token (404).");
  if (!res.ok) throw new LookupError(`Vercel refused it (${res.status})${body.error?.message ? `: ${body.error.message}` : "."}`);
  const failed = body.failed?.[0]?.error;
  if (failed) throw new LookupError(`Vercel refused it: ${failed.message ?? failed.code ?? "unknown reason"}`);
}

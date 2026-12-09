"use client";

import { useState } from "react";
import type { LookupTable } from "@/lib/lookups/catalog";

// Vault → Send to Vercel (super admins and technical admins). Puts this
// card's credential into a Vercel project's environment variables using
// a Vercel token from the vault, so the value is never copied by hand.
// Two steps on purpose: fill in, then confirm a plain sentence saying
// exactly what will change.

type Target = "production" | "preview" | "development";
type Project = { label: string; projectId: string; name: string; teamId: string | null };

const small = { padding: "6px 12px", fontSize: "0.8rem" } as const;
const label = { display: "block", fontSize: "0.78rem", color: "var(--muted)", marginBottom: 4 } as const;
const TARGET_NAMES: Record<Target, string> = { production: "Production", preview: "Preview", development: "Development" };

function andList(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function SendToVercelPanel({
  source,
  vercelTokens,
  onClose,
}: {
  source: { id: string; name: string; env_var_name: string | null };
  vercelTokens: Array<{ id: string; name: string; owner: string }>;
  onClose: () => void;
}) {
  const [vercelId, setVercelId] = useState(vercelTokens[0]?.id ?? "");
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectIdx, setProjectIdx] = useState<number>(-1);
  const [key, setKey] = useState(source.env_var_name ?? "");
  const [targets, setTargets] = useState<Record<Target, boolean>>({ production: true, preview: true, development: false });
  const [secret, setSecret] = useState(true);
  const [step, setStep] = useState<"form" | "confirm" | "done">("form");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const project = projectIdx >= 0 && projects ? projects[projectIdx] : null;
  const chosenTargets = (Object.keys(targets) as Target[]).filter((t) => targets[t]);
  const token = vercelTokens.find((v) => v.id === vercelId);
  const keyOk = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/.test(key.trim()) && !/^VERCEL_/i.test(key.trim());
  const ready = Boolean(project && keyOk && chosenTargets.length && token);

  async function loadProjects() {
    setBusy("projects");
    setError(null);
    setProjects(null);
    setProjectIdx(-1);
    try {
      const res = await fetch("/api/integrations/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: vercelId, lookup: "vercel.projects" }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.table) throw new Error(j.error || `Couldn't load projects (${res.status}).`);
      const t = j.table as LookupTable;
      const list: Project[] = t.rows.map((r) => ({
        label: `${r[0]} / ${r[2]}`,
        name: r[2],
        projectId: r[3],
        teamId: r[1].startsWith("team_") ? r[1] : null,
      }));
      setProjects(list);
      if (list.length === 1) setProjectIdx(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load projects.");
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    if (!project) return;
    setBusy("send");
    setError(null);
    try {
      const res = await fetch("/api/integrations/send-to-vercel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: source.id,
          vercelId,
          projectId: project.projectId,
          projectName: project.name,
          teamId: project.teamId,
          key: key.trim(),
          targets: chosenTargets,
          secret,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) throw new Error(j.error || `Couldn't send it (${res.status}).`);
      setDone(
        `Done. ${key.trim()} is set on ${project.name} for ${andList(chosenTargets.map((t) => TARGET_NAMES[t]))}. Vercel uses it from the next deployment; redeploy the project to apply it now.`
      );
      setStep("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send it.");
      setStep("form");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div data-guide="send-panel" className="ui-inputs" style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <div style={{ flex: "1 1 320px" }}>
          <div style={{ fontWeight: 600, marginBottom: 2 }}>Send to Vercel</div>
          <div style={{ fontSize: "0.8rem", color: "var(--paper-dim)", lineHeight: 1.5, maxWidth: 720 }}>
            Puts this credential into a Vercel project&apos;s environment variables, straight from UnyBase&apos;s server, so
            nobody copies it by hand. It&apos;s logged on this card and on the Vercel token&apos;s card.
          </div>
        </div>
        <button type="button" className="btn btn-ghost" style={small} onClick={onClose}>
          Close
        </button>
      </div>

      {!vercelTokens.length ? (
        <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--paper-dim)" }}>
          Add a Vercel token to the vault first: one that can manage the project, from your agency account or the client&apos;s.
        </p>
      ) : step === "done" ? (
        <div role="status" data-guide="send-done" style={{ fontSize: "0.88rem", lineHeight: 1.6 }}>
          {done}
        </div>
      ) : (
        <>
          <div data-guide="send-form" style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", marginBottom: 12 }}>
            <div>
              <label style={label} htmlFor={`vt-${source.id}`}>
                Vercel token from the vault
              </label>
              <div style={{ display: "flex", gap: 6 }}>
                <select
                  id={`vt-${source.id}`}
                  value={vercelId}
                  onChange={(e) => {
                    setVercelId(e.target.value);
                    setProjects(null);
                    setProjectIdx(-1);
                  }}
                  disabled={step === "confirm"}
                  style={{ flex: 1, minWidth: 0 }}
                >
                  {vercelTokens.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} · {v.owner}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn btn-ghost" style={small} onClick={loadProjects} disabled={busy !== null || step === "confirm"}>
                  {busy === "projects" ? "Loading…" : projects ? "Reload" : "Load projects"}
                </button>
              </div>
            </div>
            <div>
              <label style={label} htmlFor={`vp-${source.id}`}>
                Project
              </label>
              <select
                id={`vp-${source.id}`}
                value={projectIdx}
                onChange={(e) => setProjectIdx(Number(e.target.value))}
                disabled={!projects || step === "confirm"}
                style={{ width: "100%" }}
              >
                <option value={-1}>{projects ? (projects.length ? "Choose a project" : "No projects found") : "Load projects first"}</option>
                {(projects ?? []).map((p, i) => (
                  <option key={p.projectId} value={i}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={label} htmlFor={`vk-${source.id}`}>
                Variable name
              </label>
              <input
                id={`vk-${source.id}`}
                className="mono"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="ACME_API_KEY"
                disabled={step === "confirm"}
                style={{ width: "100%" }}
              />
              {key && !keyOk ? (
                <div style={{ fontSize: "0.75rem", color: "#ffb3b3", marginTop: 4 }}>
                  Letters, digits and underscores; not starting with a digit or VERCEL_.
                </div>
              ) : null}
            </div>
          </div>

          <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center", marginBottom: 12, fontSize: "0.85rem" }}>
            <span style={{ color: "var(--muted)", fontSize: "0.78rem" }}>Environments</span>
            {(Object.keys(TARGET_NAMES) as Target[]).map((t) => (
              <label key={t} style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={targets[t]}
                  disabled={step === "confirm"}
                  onChange={(e) => setTargets({ ...targets, [t]: e.target.checked })}
                />
                {TARGET_NAMES[t]}
              </label>
            ))}
            <span style={{ flex: 1 }} />
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
              <input type="checkbox" checked={secret} disabled={step === "confirm"} onChange={(e) => setSecret(e.target.checked)} />
              Secret (can&apos;t be read back in Vercel)
            </label>
          </div>

          {error ? (
            <div role="alert" style={{ marginBottom: 12, fontSize: "0.85rem", color: "#ffb3b3" }}>
              {error}
            </div>
          ) : null}

          {step === "form" ? (
            <button type="button" className="btn btn-amber" style={small} disabled={!ready} onClick={() => setStep("confirm")}>
              Review
            </button>
          ) : (
            <div
              data-guide="send-confirm"
              style={{ padding: "12px 14px", borderRadius: 8, border: "1px solid rgba(242,169,59,.35)", background: "rgba(242,169,59,.08)" }}
            >
              <p style={{ margin: "0 0 10px", fontSize: "0.88rem", lineHeight: 1.6 }}>
                Set <strong className="mono">{key.trim()}</strong> on <strong>{project?.name}</strong> for{" "}
                {andList(chosenTargets.map((t) => TARGET_NAMES[t]))} as a {secret ? "Secret" : "Config value"}, using the
                Vercel token &ldquo;{token?.name}&rdquo;. If {key.trim()} already exists there, its value is replaced.
              </p>
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="btn btn-amber" style={small} disabled={busy !== null} onClick={send}>
                  {busy === "send" ? "Sending…" : "Send to Vercel"}
                </button>
                <button type="button" className="btn btn-ghost" style={small} disabled={busy !== null} onClick={() => setStep("form")}>
                  Back
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

"use client";

import { useMemo, useState } from "react";
import { providerLabel, type IntegrationType } from "@/lib/integrations";
import {
  explorerTarget,
  lookupsFor,
  type ExploreResult,
  type LookupTable,
} from "@/lib/lookups/catalog";
import { redactText } from "@/lib/lookups/redact";
import { RequestLookupForm } from "@/components/RequestLookupForm";

// Vault → Look up (super admins and technical admins). Runs a
// read-only lookup or a single GET with the key stored on this card,
// on UnyBase's server. The key never comes to the browser; answers are
// names and IDs, with anything key-shaped already hidden.

type Target = {
  id: string;
  name: string;
  integration_type: IntegrationType;
  custom_provider_name?: string | null;
  base_url: string | null;
};

const small = { padding: "6px 12px", fontSize: "0.8rem" } as const;

async function toClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function csvCell(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "lookup";
}

export function LookupPanel({
  integration,
  onClose,
  initial,
}: {
  integration: Target;
  onClose?: () => void;
  initial?: { table?: LookupTable; explore?: { path: string; result: ExploreResult } };
}) {
  const provider = providerLabel(integration);
  const lookups = lookupsFor(integration.integration_type);
  const target = explorerTarget(integration.integration_type, integration.base_url);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LookupTable | null>(initial?.table ?? null);
  const [filter, setFilter] = useState("");
  const [flash, setFlash] = useState<string | null>(null);
  const [path, setPath] = useState(initial?.explore?.path ?? target.example);
  const [explored, setExplored] = useState<ExploreResult | null>(initial?.explore?.result ?? null);
  const [exploreError, setExploreError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  function show(msg: string) {
    setFlash(msg);
    setTimeout(() => setFlash(null), 2200);
  }

  const rows = useMemo(() => {
    if (!result) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return result.rows;
    return result.rows.filter((r) => r.some((c) => c.toLowerCase().includes(q)));
  }, [result, filter]);

  async function run(lookup: string) {
    setBusy(lookup);
    setError(null);
    try {
      const res = await fetch("/api/integrations/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: integration.id, lookup }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.table) throw new Error(j.error || `Lookup failed (${res.status}).`);
      setResult(j.table as LookupTable);
      setFilter("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lookup failed.");
    } finally {
      setBusy(null);
    }
  }

  async function explore() {
    setBusy("explore");
    setExploreError(null);
    try {
      const res = await fetch("/api/integrations/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: integration.id, explore: path }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.response) throw new Error(j.error || `Request failed (${res.status}).`);
      setExplored(j.response as ExploreResult);
    } catch (e) {
      setExploreError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(null);
    }
  }

  function forChat(): string {
    if (!result) return "";
    const today = new Date().toISOString().slice(0, 10);
    const head = `${result.title} — from the UnyBase vault entry "${integration.name}", ${today}${
      rows.length !== result.rows.length ? ` (${rows.length} of ${result.rows.length} rows, filtered by "${filter.trim()}")` : ""
    }.`;
    const lines = [head, "", result.columns.map((c) => c.label).join(" | "), ...rows.map((r) => r.join(" | "))];
    return redactText(lines.join("\n")).text;
  }

  function csv(): string {
    if (!result) return "";
    const lines = [result.columns.map((c) => csvCell(c.label)).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
    return redactText(lines.join("\n")).text + "\n";
  }

  return (
    <div
      data-guide="lookup-panel"
      className="ui-inputs"
      style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--line)" }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <div style={{ flex: "1 1 320px" }}>
          <div style={{ fontWeight: 600, marginBottom: 2 }}>Look up in {provider}</div>
          <div style={{ fontSize: "0.8rem", color: "var(--paper-dim)", lineHeight: 1.5, maxWidth: 720 }}>
            Read-only. UnyBase asks {provider} with the key on this card; the key stays on the server and is never
            shown here. Anything that looks like a key in the answer is hidden. Each run is added to this card&apos;s
            history.
          </div>
        </div>
        {onClose ? (
          <button type="button" className="btn btn-ghost" style={small} onClick={onClose}>
            Close
          </button>
        ) : null}
      </div>

      {lookups.length ? (
        <div data-guide="lookup-actions" style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
          {lookups.map((l, n) => (
            <div key={l.id} style={{ display: "flex", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
              <button
                type="button"
                className={n === 0 ? "btn btn-amber" : "btn btn-ghost"}
                style={{ ...small, minWidth: 150 }}
                disabled={busy !== null}
                onClick={() => run(l.id)}
              >
                {busy === l.id ? "Asking…" : l.label}
              </button>
              <div style={{ flex: "1 1 280px", fontSize: "0.8rem", color: "var(--paper-dim)", lineHeight: 1.5, paddingTop: 4 }}>
                {l.description}
                {l.needs ? <span style={{ color: "var(--muted)" }}> {l.needs}</span> : null}
              </div>
            </div>
          ))}
          {busy && busy !== "explore" ? (
            <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
              Asking {provider}. A large account can take up to a minute.
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          style={{
            padding: "10px 14px",
            marginBottom: 12,
            border: "1px solid rgba(240,80,80,.3)",
            background: "rgba(240,80,80,.1)",
            color: "#ffb3b3",
            borderRadius: 8,
            fontSize: "0.85rem",
          }}
        >
          {error}
        </div>
      ) : null}

      {result ? (
        <div data-guide="lookup-results" style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
            <strong style={{ fontSize: "0.92rem" }}>{result.title}</strong>
            <span style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
              {result.rows.length} {result.rows.length === 1 ? "row" : "rows"} · {result.requests}{" "}
              {result.requests === 1 ? "request" : "requests"}
              {result.hidden ? ` · ${result.hidden} hidden` : ""}
            </span>
            <span style={{ flex: 1 }} />
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter"
              aria-label="Filter rows"
              style={{ width: 160, padding: "5px 10px", fontSize: "0.8rem" }}
            />
            <button
              type="button"
              className="btn btn-amber"
              style={small}
              onClick={async () => show((await toClipboard(forChat())) ? "Copied for chat" : "Couldn't copy")}
            >
              Copy for chat
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={small}
              onClick={() => download(`${slug(integration.name)}-${slug(result.title)}.csv`, csv(), "text/csv")}
            >
              Download CSV
            </button>
          </div>
          {flash ? (
            <div role="status" style={{ fontSize: "0.8rem", color: "var(--paper-dim)", marginBottom: 6 }}>
              {flash}
            </div>
          ) : null}
          {result.notes.length ? (
            <ul style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: "0.78rem", color: "var(--muted)", lineHeight: 1.5, listStyleType: "disc" }}>
              {result.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : null}
          <div style={{ overflow: "auto", maxHeight: 420, border: "1px solid var(--line)", borderRadius: 8 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.8rem" }}>
              <thead>
                <tr>
                  {result.columns.map((c) => (
                    <th
                      key={c.label}
                      style={{
                        position: "sticky",
                        top: 0,
                        background: "var(--ink-2)",
                        textAlign: "left",
                        padding: "7px 10px",
                        fontWeight: 500,
                        color: "var(--muted)",
                        whiteSpace: "nowrap",
                        borderBottom: "1px solid var(--line)",
                      }}
                    >
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={result.columns.length} style={{ padding: 12, color: "var(--muted)" }}>
                      {result.rows.length ? "No rows match the filter." : "Nothing found."}
                    </td>
                  </tr>
                ) : (
                  rows.map((r, ri) => (
                    <tr key={ri} style={{ borderTop: ri ? "1px solid var(--line)" : undefined }}>
                      {r.map((cell, ci) => {
                        const isId = result.columns[ci]?.id && cell;
                        return (
                          <td key={ci} style={{ padding: "6px 10px", verticalAlign: "top", maxWidth: 360 }}>
                            {isId ? (
                              <button
                                type="button"
                                className="mono"
                                title="Copy"
                                onClick={async () => show((await toClipboard(cell)) ? `Copied ${cell}` : "Couldn't copy")}
                                style={{
                                  font: "inherit",
                                  fontSize: "0.78rem",
                                  color: "var(--sky)",
                                  background: "transparent",
                                  border: "1px dashed rgba(90,169,230,.35)",
                                  borderRadius: 4,
                                  padding: "1px 6px",
                                  cursor: "copy",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {cell}
                              </button>
                            ) : (
                              <span style={{ color: cell.startsWith("(") ? "var(--muted)" : "var(--paper)" }}>{cell}</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <details data-guide="lookup-explorer" open={!lookups.length || Boolean(initial?.explore)}>
        <summary style={{ cursor: "pointer", fontSize: "0.85rem", fontWeight: 500 }}>API explorer · one read-only GET</summary>
        <div style={{ marginTop: 10 }}>
          {target.origin ? (
            <>
              <div style={{ fontSize: "0.78rem", color: "var(--paper-dim)", marginBottom: 8, lineHeight: 1.5 }}>
                For anything the lookups above don&apos;t cover. Requests can only go to{" "}
                <span className="mono">{target.origin}</span> and only read. Endpoints that return secret values are
                blocked.
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <span className="mono" style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                  GET {target.origin}
                </span>
                <input
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && busy === null) explore();
                  }}
                  aria-label="Path"
                  placeholder={target.example}
                  className="mono"
                  style={{ flex: "1 1 240px", padding: "6px 10px", fontSize: "0.8rem" }}
                />
                <button type="button" className="btn btn-ghost" style={small} disabled={busy !== null} onClick={explore}>
                  {busy === "explore" ? "Sending…" : "Send GET"}
                </button>
              </div>
            </>
          ) : (
            <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>{target.problem}</div>
          )}
          {exploreError ? (
            <div role="alert" style={{ marginTop: 8, fontSize: "0.82rem", color: "#ffb3b3" }}>
              {exploreError}
            </div>
          ) : null}
          {explored ? (
            <div style={{ marginTop: 10 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 6, fontSize: "0.78rem" }}>
                <span className={`pill ${explored.status < 300 ? "pill-good" : "pill-warn"}`}>{explored.status}</span>
                <span className="mono" style={{ color: "var(--paper-dim)", wordBreak: "break-all" }}>
                  {explored.url}
                </span>
                {explored.contentType ? <span style={{ color: "var(--muted)" }}>{explored.contentType}</span> : null}
                {explored.hidden ? <span style={{ color: "var(--muted)" }}>· {explored.hidden} hidden</span> : null}
                <span style={{ flex: 1 }} />
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={small}
                  onClick={async () =>
                    show((await toClipboard(redactText(explored.body).text)) ? "Copied the answer" : "Couldn't copy")
                  }
                >
                  Copy answer
                </button>
              </div>
              {explored.redirectedTo ? (
                <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginBottom: 6 }}>
                  Redirects to <span className="mono">{explored.redirectedTo}</span>
                </div>
              ) : null}
              <pre
                className="mono"
                tabIndex={0}
                style={{
                  margin: 0,
                  maxHeight: 360,
                  overflow: "auto",
                  padding: 12,
                  borderRadius: 8,
                  border: "1px solid var(--line)",
                  background: "var(--ink)",
                  color: "var(--paper-dim)",
                  fontSize: "0.76rem",
                  lineHeight: 1.5,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}
              >
                {explored.body || "(empty answer)"}
                {explored.truncated && !/over 1 MB/.test(explored.body) ? "\n… (cut off)" : ""}
              </pre>
            </div>
          ) : null}
        </div>
      </details>

      <div data-guide="lookup-request" style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed var(--line)" }}>
        {requesting ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
              <strong style={{ fontSize: "0.88rem", flex: 1 }}>Request a lookup</strong>
              <button type="button" className="btn btn-ghost" style={small} onClick={() => setRequesting(false)}>
                Cancel
              </button>
            </div>
            <RequestLookupForm integrationId={integration.id} defaultService={provider} />
          </>
        ) : (
          <button
            type="button"
            onClick={() => setRequesting(true)}
            style={{ background: "none", border: 0, padding: 0, color: "var(--sky)", cursor: "pointer", fontSize: "0.84rem" }}
          >
            Don&apos;t see what you need? Request a lookup
          </button>
        )}
      </div>
    </div>
  );
}

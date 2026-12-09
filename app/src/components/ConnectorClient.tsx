"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// Admin → Claude connector: the connector URL with a copy button, and
// the list of connected Claude sessions with Disconnect.

export type ConnectorSessionView = {
  id: string;
  user_email: string;
  client_name: string | null;
  created_at: string;
  last_used_at: string | null;
  refresh_expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
};

const small = { padding: "6px 12px", fontSize: "0.8rem" } as const;

function when(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export function ConnectorUrl({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div data-guide="connector-url" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <code
        className="mono"
        style={{
          flex: "1 1 280px",
          padding: "9px 12px",
          borderRadius: 8,
          border: "1px solid var(--line)",
          background: "var(--ink)",
          fontSize: "0.9rem",
          wordBreak: "break-all",
        }}
      >
        {url}
      </code>
      <button
        type="button"
        className="btn btn-amber"
        style={small}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? "Copied" : "Copy URL"}
      </button>
    </div>
  );
}

export function ConnectorSessions({
  sessions,
  showPerson,
  demo = false,
}: {
  sessions: ConnectorSessionView[];
  showPerson: boolean;
  demo?: boolean;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function disconnect(id: string) {
    if (demo) return;
    setBusy(id);
    setError(null);
    try {
      const res = await fetch("/api/connector/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Failed (${res.status})`);
      setConfirm(null);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't disconnect.");
    } finally {
      setBusy(null);
    }
  }

  const active = sessions.filter((s) => !s.revoked_at && Date.parse(s.refresh_expires_at) > Date.now());
  const ended = sessions.filter((s) => !active.includes(s)).slice(0, 10);

  const cell = { padding: "8px 10px", borderTop: "1px solid var(--line)", verticalAlign: "top" } as const;
  const head = { padding: "8px 10px", textAlign: "left", fontSize: "0.76rem", fontWeight: 500, color: "var(--muted)" } as const;

  return (
    <div data-guide="connector-sessions">
      {error ? (
        <p role="alert" style={{ color: "#ffb3b3", fontSize: "0.85rem" }}>
          {error}
        </p>
      ) : null}
      {active.length === 0 ? (
        <p style={{ margin: 0, color: "var(--paper-dim)", fontSize: "0.9rem" }}>
          Nothing connected yet. Once you approve Claude, the connection shows here.
        </p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.86rem", minWidth: 560 }}>
            <thead>
              <tr>
                {showPerson ? <th style={head}>Person</th> : null}
                <th style={head}>App</th>
                <th style={head}>Connected</th>
                <th style={head}>Last used</th>
                <th style={head}>Ends if unused by</th>
                <th style={head} />
              </tr>
            </thead>
            <tbody>
              {active.map((s) => (
                <tr key={s.id}>
                  {showPerson ? <td style={cell}>{s.user_email}</td> : null}
                  <td style={cell}>{s.client_name || "Claude"}</td>
                  <td style={{ ...cell, color: "var(--paper-dim)" }}>{when(s.created_at)}</td>
                  <td style={{ ...cell, color: "var(--paper-dim)" }}>{when(s.last_used_at)}</td>
                  <td style={{ ...cell, color: "var(--paper-dim)" }}>{when(s.refresh_expires_at)}</td>
                  <td style={{ ...cell, textAlign: "right", whiteSpace: "nowrap" }}>
                    {confirm === s.id ? (
                      <>
                        <span style={{ fontSize: "0.8rem", color: "var(--paper-dim)", marginRight: 8 }}>Disconnect?</span>
                        <button type="button" className="btn btn-danger" style={small} disabled={busy !== null} onClick={() => disconnect(s.id)}>
                          {busy === s.id ? "…" : "Yes"}
                        </button>{" "}
                        <button type="button" className="btn btn-ghost" style={small} onClick={() => setConfirm(null)}>
                          No
                        </button>
                      </>
                    ) : (
                      <button type="button" className="btn btn-ghost" style={small} onClick={() => setConfirm(s.id)}>
                        Disconnect
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ended.length ? (
        <details style={{ marginTop: 12 }}>
          <summary style={{ cursor: "pointer", fontSize: "0.82rem", color: "var(--paper-dim)" }}>Recently ended ({ended.length})</summary>
          <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: "0.82rem", color: "var(--muted)", lineHeight: 1.6, listStyleType: "disc" }}>
            {ended.map((s) => (
              <li key={s.id}>
                {showPerson ? `${s.user_email}: ` : ""}connected {when(s.created_at)},{" "}
                {s.revoked_at ? `ended ${when(s.revoked_at)} (${s.revoked_reason ?? "disconnected"})` : "expired after 30 days unused"}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export type UnmatchedRow = {
  id: string;
  email: string | null;
  kind: "paid" | "cancelled";
  eventType: string;
  /** Price option name from systeme.io, e.g. "UnyBase Premium - Yearly". */
  planLabel: string | null;
  receivedAt: string;
};

// Super admin: payments systeme.io sent for an email no UnyBase account
// uses. Each links by itself when that email signs up; this is for the
// ones that won't (paid with a different email than their account's).
export function UnmatchedPayments({ rows, demo = false }: { rows: UnmatchedRow[]; demo?: boolean }) {
  return (
    <div className="card" id="unmatched" data-guide="unmatched-panel" style={{ marginBottom: 24, scrollMarginTop: 80 }}>
      <div data-guide="unmatched-head" style={{ marginBottom: 10 }}>
        <div style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          Unmatched payments
          {rows.length ? <span className="pill pill-warn">{rows.length} waiting</span> : null}
        </div>
        <div style={{ fontSize: "0.82rem", color: "var(--paper-dim)", maxWidth: 760 }}>
          Payments systeme.io sent for an email that no UnyBase account uses. They link by themselves when
          someone signs up and confirms that email, and the payer has been emailed to do so. If they already
          have an account under a different email, link the payment to it here.
        </div>
      </div>
      {rows.length === 0 ? (
        <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>
          Nothing waiting: every payment systeme.io has sent belongs to an account.
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="tbl" style={{ fontSize: "0.82rem" }}>
            <thead>
              <tr>
                <th>When</th>
                <th>Paid as</th>
                <th>What</th>
                <th style={{ textAlign: "right" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <UnmatchedRowView key={r.id} row={r} demo={demo} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function UnmatchedRowView({ row, demo }: { row: UnmatchedRow; demo: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<"idle" | "link" | "dismiss">("idle");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function send(action: "link" | "dismiss") {
    if (demo) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, event_id: row.id, account_email: email }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string; applied?: string | null };
      if (!res.ok) {
        setMsg({ ok: false, text: j.error ?? "That didn't work. Try again." });
        return;
      }
      setMsg({
        ok: true,
        text:
          action === "dismiss"
            ? "Set aside."
            : j.applied === "paid"
              ? "Linked. Their account is active and they've been emailed."
              : "Linked.",
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr>
      <td style={{ color: "var(--paper-dim)", whiteSpace: "nowrap", verticalAlign: "top" }}>
        {new Date(row.receivedAt).toLocaleString()}
      </td>
      <td style={{ verticalAlign: "top" }}>{row.email ?? "No email in the payment"}</td>
      <td style={{ verticalAlign: "top" }}>
        <span className={row.kind === "paid" ? "pill pill-good" : "pill pill-warn"}>
          {row.kind === "paid" ? "Payment" : "Cancellation or refund"}
        </span>
        {row.planLabel ? <div style={{ color: "var(--paper-dim)", marginTop: 4 }}>{row.planLabel}</div> : null}
      </td>
      <td style={{ textAlign: "right", verticalAlign: "top", minWidth: 280 }}>
        {mode === "idle" ? (
          <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
            <button type="button" className="btn btn-amber" style={{ padding: "6px 12px", fontSize: "0.8rem" }} onClick={() => setMode("link")}>
              Link to account
            </button>
            <button type="button" className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: "0.8rem" }} onClick={() => setMode("dismiss")}>
              Dismiss
            </button>
          </div>
        ) : mode === "link" ? (
          <form
            className="ui-inputs"
            style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}
            onSubmit={(e) => {
              e.preventDefault();
              send("link");
            }}
          >
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Their UnyBase account email"
              aria-label="Their UnyBase account email"
              style={{ minWidth: 220 }}
              autoFocus={!demo}
            />
            <button type="submit" className="btn btn-amber" style={{ padding: "6px 12px", fontSize: "0.8rem" }} disabled={busy}>
              {busy ? "Linking…" : "Link"}
            </button>
            <button type="button" className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: "0.8rem" }} onClick={() => setMode("idle")}>
              Cancel
            </button>
          </form>
        ) : (
          <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center" }}>
            <span style={{ color: "var(--paper-dim)" }}>No account is changed.</span>
            <button type="button" className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: "0.8rem" }} disabled={busy} onClick={() => send("dismiss")}>
              {busy ? "…" : "Set it aside"}
            </button>
            <button type="button" className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: "0.8rem" }} onClick={() => setMode("idle")}>
              Cancel
            </button>
          </div>
        )}
        {msg ? (
          <div style={{ marginTop: 6, fontSize: "0.78rem", color: msg.ok ? "var(--good)" : "var(--danger)" }}>{msg.text}</div>
        ) : null}
      </td>
    </tr>
  );
}

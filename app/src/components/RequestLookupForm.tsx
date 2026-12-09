"use client";

import { useState } from "react";
import type { IntegrationRequest } from "@/lib/integrationRequests";

// Ask for a lookup or action UnyBase doesn't have yet. Used in the vault's
// Look up panel (with the card filled in) and on Admin → Integration
// requests. Super admins get an email and decide.

const label = { display: "block", fontSize: "0.78rem", color: "var(--muted)", marginBottom: 4 } as const;

export function RequestLookupForm({
  integrationId,
  defaultService = "",
  onDone,
  compact = false,
}: {
  integrationId?: string | null;
  defaultService?: string;
  onDone?: (r: IntegrationRequest) => void;
  compact?: boolean;
}) {
  const [service, setService] = useState(defaultService);
  const [need, setNeed] = useState("");
  const [access, setAccess] = useState<"read" | "write">("read");
  const [docsUrl, setDocsUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/integration-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service, need, access, docsUrl, integrationId: integrationId ?? null }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.request) throw new Error(j.error || `Couldn't send it (${res.status}).`);
      setSent(true);
      onDone?.(j.request as IntegrationRequest);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send it.");
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div role="status" data-guide="request-sent" style={{ fontSize: "0.85rem", lineHeight: 1.6, color: "var(--paper-dim)" }}>
        Sent. The super admins have an email about it, and you&apos;ll get one when it&apos;s decided. You can follow it in Admin →
        Integration requests.
      </div>
    );
  }

  return (
    <div data-guide="request-form" className="ui-inputs">
      <div style={{ display: "grid", gap: 12, gridTemplateColumns: compact ? "1fr" : "minmax(180px, 1fr) minmax(220px, 2fr)" }}>
        <div>
          <label style={label} htmlFor={`rq-service-${integrationId ?? "new"}`}>
            Service or program
          </label>
          <input
            id={`rq-service-${integrationId ?? "new"}`}
            value={service}
            onChange={(e) => setService(e.target.value)}
            placeholder="e.g. Airtable, Stripe, a Postgres database"
            style={{ width: "100%" }}
          />
        </div>
        <div>
          <label style={label} htmlFor={`rq-docs-${integrationId ?? "new"}`}>
            Docs link (optional)
          </label>
          <input
            id={`rq-docs-${integrationId ?? "new"}`}
            value={docsUrl}
            onChange={(e) => setDocsUrl(e.target.value)}
            placeholder="https://"
            style={{ width: "100%" }}
          />
        </div>
      </div>
      <div style={{ marginTop: 12 }}>
        <label style={label} htmlFor={`rq-need-${integrationId ?? "new"}`}>
          What do you need to find or do?
        </label>
        <textarea
          id={`rq-need-${integrationId ?? "new"}`}
          value={need}
          onChange={(e) => setNeed(e.target.value)}
          rows={3}
          placeholder="e.g. List every Airtable base and table with their IDs, so I can set up the client's form."
          style={{ width: "100%", resize: "vertical" }}
        />
      </div>
      <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center", margin: "10px 0 12px", fontSize: "0.85rem" }}>
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
          <input type="radio" name={`rq-access-${integrationId ?? "new"}`} checked={access === "read"} onChange={() => setAccess("read")} />
          Only reads
        </label>
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
          <input type="radio" name={`rq-access-${integrationId ?? "new"}`} checked={access === "write"} onChange={() => setAccess("write")} />
          Also changes something (creates, updates or deletes)
        </label>
      </div>
      {error ? (
        <div role="alert" style={{ marginBottom: 10, fontSize: "0.85rem", color: "#ffb3b3" }}>
          {error}
        </div>
      ) : null}
      <button type="button" className="btn btn-amber" style={{ padding: "6px 14px", fontSize: "0.82rem" }} disabled={busy} onClick={submit}>
        {busy ? "Sending…" : "Send request"}
      </button>
    </div>
  );
}

"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { RequestLookupForm } from "@/components/RequestLookupForm";
import {
  STATUSES,
  STATUS_LABEL,
  buildRequestPrompt,
  type IntegrationRequest,
  type RequestStatus,
} from "@/lib/integrationRequests";

// Admin → Integration requests. Super admins see every request and
// decide; technical admins see their own and their status.

const small = { padding: "5px 12px", fontSize: "0.8rem" } as const;

export function RequestsHeader({ isSuper }: { isSuper: boolean }) {
  return (
    <div style={{ marginBottom: 20 }}>
      <h1 style={{ margin: "0 0 6px", fontSize: "1.6rem", fontWeight: 600 }}>Integration requests</h1>
      <p style={{ margin: 0, color: "var(--paper-dim)", maxWidth: 760, lineHeight: 1.6 }}>
        {isSuper
          ? "Lookups and actions people have asked UnyBase to support. Approve the ones worth building and copy the build prompt into Claude; decline the rest with a reason. The requester gets an email either way."
          : "Lookups and actions you've asked UnyBase to support, and what was decided."}
      </p>
    </div>
  );
}


const PILL: Record<RequestStatus, string> = {
  new: "pill-warn",
  reviewing: "",
  approved: "pill-good",
  declined: "",
  built: "pill-good",
};

function when(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function IntegrationRequestsClient({
  requests,
  isSuper,
  demo = false,
}: {
  requests: IntegrationRequest[];
  isSuper: boolean;
  demo?: boolean;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState<RequestStatus | "open" | "all">("open");
  const [showForm, setShowForm] = useState(false);
  const [deciding, setDeciding] = useState<{ id: string; status: RequestStatus } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: requests.length, open: 0 };
    for (const s of STATUSES) c[s] = 0;
    for (const r of requests) {
      c[r.status]++;
      if (r.status === "new" || r.status === "reviewing" || r.status === "approved") c.open++;
    }
    return c;
  }, [requests]);

  const shown = requests.filter((r) =>
    filter === "all" ? true : filter === "open" ? ["new", "reviewing", "approved"].includes(r.status) : r.status === filter
  );

  async function decide(id: string, status: RequestStatus, withNote: string) {
    if (demo) return;
    setBusy(id);
    setError(null);
    try {
      const res = await fetch("/api/integration-requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status, note: withNote }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Couldn't update it (${res.status}).`);
      setDeciding(null);
      setNote("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update it.");
    } finally {
      setBusy(null);
    }
  }

  async function copyPrompt(r: IntegrationRequest) {
    try {
      await navigator.clipboard.writeText(buildRequestPrompt(r));
      setCopied(r.id);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied(null);
    }
  }

  const filters: Array<{ key: RequestStatus | "open" | "all"; label: string }> = [
    { key: "open", label: "Open" },
    ...STATUSES.map((s) => ({ key: s, label: STATUS_LABEL[s] })),
    { key: "all", label: "All" },
  ];

  return (
    <>
      <section className="card" data-guide="requests-new" style={{ marginBottom: 20 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <h2 style={{ margin: "0 0 4px", fontSize: "1.1rem", fontWeight: 600 }}>Request an integration</h2>
            <p style={{ margin: 0, color: "var(--paper-dim)", fontSize: "0.9rem", lineHeight: 1.6 }}>
              For a program or a lookup UnyBase doesn&apos;t have yet. You can also ask from a vault card&apos;s Look up panel.
            </p>
          </div>
          <button type="button" className="btn btn-ghost" style={small} onClick={() => setShowForm(!showForm)}>
            {showForm ? "Close" : "New request"}
          </button>
        </div>
        {showForm ? (
          <div style={{ marginTop: 16 }}>
            <RequestLookupForm onDone={() => router.refresh()} />
          </div>
        ) : null}
      </section>

      <div data-guide="requests-filter" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
        {filters.map((f) => (
          <button
            key={f.key}
            type="button"
            className={filter === f.key ? "btn btn-amber" : "btn btn-ghost"}
            style={small}
            onClick={() => setFilter(f.key)}
          >
            {f.label} ({counts[f.key] ?? 0})
          </button>
        ))}
      </div>

      {error ? (
        <p role="alert" style={{ color: "#ffb3b3", fontSize: "0.85rem" }}>
          {error}
        </p>
      ) : null}

      {shown.length === 0 ? (
        <div className="card" style={{ textAlign: "center", padding: 32, color: "var(--paper-dim)" }}>
          {requests.length ? "Nothing here with this filter." : "No requests yet."}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {shown.map((r, i) => (
            <article key={r.id} className="card" data-guide={i === 0 ? "request-card" : undefined}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                <strong style={{ fontSize: "1rem" }}>{r.service}</strong>
                <span className={`pill ${r.access === "write" ? "pill-warn" : ""}`}>{r.access === "write" ? "Changes something" : "Read-only"}</span>
                <span className={`pill ${PILL[r.status]}`} data-guide={i === 0 ? "request-status" : undefined}>
                  {STATUS_LABEL[r.status]}
                </span>
              </div>
              <p style={{ margin: "0 0 8px", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{r.need}</p>
              <div style={{ fontSize: "0.8rem", color: "var(--muted)", lineHeight: 1.6 }}>
                {isSuper ? <>From {r.requested_by_email} · </> : null}
                {when(r.created_at)}
                {r.integration_name ? <> · from the vault card &ldquo;{r.integration_name}&rdquo;</> : null}
                {r.docs_url ? (
                  <>
                    {" "}
                    ·{" "}
                    <a href={r.docs_url} target="_blank" rel="noreferrer" style={{ color: "var(--sky)" }}>
                      docs
                    </a>
                  </>
                ) : null}
              </div>
              {r.decision_note || r.decided_by_email ? (
                <div
                  style={{
                    marginTop: 10,
                    fontSize: "0.85rem",
                    borderLeft: "2px solid var(--line)",
                    paddingLeft: 10,
                    color: "var(--paper-dim)",
                    lineHeight: 1.55,
                  }}
                >
                  {r.decision_note ? <div style={{ whiteSpace: "pre-wrap" }}>{r.decision_note}</div> : null}
                  <div style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
                    {r.status === "reviewing" ? "Being reviewed" : STATUS_LABEL[r.status]} by {r.decided_by_email}
                    {r.decided_at ? ` on ${when(r.decided_at)}` : ""}
                  </div>
                </div>
              ) : null}

              {isSuper ? (
                <div data-guide={i === 0 ? "request-actions" : undefined} style={{ marginTop: 12 }}>
                  {deciding?.id === r.id ? (
                    <div className="ui-inputs">
                      <textarea
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        rows={2}
                        placeholder={deciding.status === "declined" ? "Why, so the requester knows (they get this by email)" : "Note for the requester (optional, sent by email)"}
                        style={{ width: "100%", resize: "vertical", marginBottom: 8 }}
                      />
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="button"
                          className={deciding.status === "declined" ? "btn btn-danger" : "btn btn-amber"}
                          style={small}
                          disabled={busy !== null}
                          onClick={() => decide(r.id, deciding.status, note)}
                        >
                          {busy === r.id ? "Saving…" : `${STATUS_LABEL[deciding.status]} and email ${r.requested_by_email}`}
                        </button>
                        <button type="button" className="btn btn-ghost" style={small} onClick={() => setDeciding(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {r.status === "new" ? (
                        <button type="button" className="btn btn-ghost" style={small} disabled={busy !== null} onClick={() => decide(r.id, "reviewing", "")}>
                          Mark reviewing
                        </button>
                      ) : null}
                      {r.status === "new" || r.status === "reviewing" ? (
                        <>
                          <button type="button" className="btn btn-amber" style={small} onClick={() => { setDeciding({ id: r.id, status: "approved" }); setNote(""); }}>
                            Approve
                          </button>
                          <button type="button" className="btn btn-ghost" style={small} onClick={() => { setDeciding({ id: r.id, status: "declined" }); setNote(""); }}>
                            Decline
                          </button>
                        </>
                      ) : null}
                      {r.status === "approved" ? (
                        <button type="button" className="btn btn-amber" style={small} onClick={() => { setDeciding({ id: r.id, status: "built" }); setNote(""); }}>
                          Mark built
                        </button>
                      ) : null}
                      {r.status !== "declined" ? (
                        <button type="button" className="btn btn-ghost" style={small} data-guide={i === 0 ? "request-prompt" : undefined} onClick={() => copyPrompt(r)}>
                          {copied === r.id ? "Copied" : "Copy build prompt"}
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// Runs the systeme.io check for every account now (the nightly sweep
// does the same): subscriptions -> active / lapsed / cancelled, plus any
// missing segment tags.
export function SystemeSyncButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/systeme-sync", { method: "POST" });
      const j = (await res.json().catch(() => ({}))) as Record<string, number | string | undefined>;
      if (!res.ok) setMsg(String(j.error ?? "Failed."));
      else {
        const n = (k: string) => Number(j[k] ?? 0);
        const parts = [
          `newly active ${n("activated") + n("recovered")}`,
          `payment problems ${n("payment_failed")}`,
          `cancelled ${n("cancelled")}`,
          `tags added ${n("tagged_signup") + n("tagged_customer")}`,
        ];
        if (n("unchecked")) parts.push(`couldn't check ${n("unchecked")}`);
        if (n("failed")) parts.push(`tagging failed ${n("failed")}`);
        setMsg(parts.join(" · "));
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ textAlign: "right" }}>
      <button type="button" className="btn btn-ghost" onClick={run} disabled={busy} style={{ fontSize: "0.82rem" }}>
        {busy ? "Syncing…" : "Sync with systeme.io"}
      </button>
      {msg ? <div style={{ fontSize: "0.75rem", color: "var(--paper-dim)", marginTop: 4 }}>{msg}</div> : null}
    </div>
  );
}

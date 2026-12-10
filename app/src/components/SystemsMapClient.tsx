"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  SYSTEMS_MAP_CSS,
  buildStandaloneSystemsMap,
  buildSystemsMapPrompt,
  diffMaps,
  renderSystemsMapHtml,
  type MapDiff,
  type SystemsMapData,
} from "@/lib/systemsMap";
import type { SnapshotKind, SnapshotRow } from "@/lib/systemsMapData";

// Dashboard → Systems map. The drawing comes from src/lib/systemsMap.ts,
// the same code that writes the exported .html file and the printed
// PDF, so all three always agree.

export type Workspace = { id: string; email: string; full: boolean };
export type Snapshot = SnapshotRow & { canDelete: boolean };

const small = { padding: "6px 12px", fontSize: "0.82rem" } as const;

const KIND: Record<SnapshotKind, string> = {
  manual: "Saved",
  monthly: "Monthly",
  upload: "Uploaded",
  paste: "Pasted",
};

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

function fmt(iso: string, withTime = false) {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

// Shown in the viewer's own time zone, which the server can't know.
function When({ iso, withTime }: { iso: string; withTime?: boolean }) {
  const [text, setText] = useState(() => iso.slice(0, 10));
  useEffect(() => setText(fmt(iso, withTime)), [iso, withTime]);
  return <time dateTime={iso}>{text}</time>;
}

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch("/api/systems-map", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : "Something went wrong. Try again.");
  return json;
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "workspace";
}

export function MapCanvas({ data, label }: { data: SystemsMapData; label?: string }) {
  const drawn = useMemo(() => renderSystemsMapHtml(data), [data]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1100);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [note, setNote] = useState("");

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = Math.max(0.3, Math.min(1, (width - 2) / drawn.width));
  const scale = zoom === "fit" ? fit : zoom;
  const step = (f: number) => setZoom(Math.max(0.3, Math.min(2, Math.round(scale * f * 100) / 100)));
  const file = `systems-map-${slug(data.workspace.email)}-${data.generatedAt.slice(0, 10)}`;

  function exportPdf() {
    const w = window.open("", "_blank");
    if (!w) {
      setNote("Your browser blocked the print window. Allow pop-ups for this site, then try again.");
      return;
    }
    w.document.open();
    w.document.write(buildStandaloneSystemsMap(data, { print: true, label }));
    w.document.close();
    setNote("In the print window that opened, choose “Save as PDF” as the printer.");
  }

  return (
    <section aria-label="Systems map">
      <style dangerouslySetInnerHTML={{ __html: SYSTEMS_MAP_CSS }} />
      <div data-guide="sm-tools" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <button type="button" className="btn btn-ghost" style={small} onClick={() => step(1 / 1.25)} aria-label="Zoom out">
          −
        </button>
        <span className="mono" style={{ minWidth: 48, textAlign: "center", fontSize: "0.82rem", color: "var(--paper-dim)" }}>
          {Math.round(scale * 100)}%
        </span>
        <button type="button" className="btn btn-ghost" style={small} onClick={() => step(1.25)} aria-label="Zoom in">
          +
        </button>
        <button type="button" className="btn btn-ghost" style={small} onClick={() => setZoom("fit")}>
          Fit to width
        </button>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="btn btn-ghost"
          style={small}
          onClick={() => {
            download(`${file}.html`, buildStandaloneSystemsMap(data, { label }), "text/html");
            setNote("Saved as an .html file. It opens in any browser, with no connection needed.");
          }}
        >
          Export HTML
        </button>
        <button type="button" className="btn btn-ghost" style={small} onClick={exportPdf}>
          Export PDF
        </button>
      </div>
      {note ? (
        <p role="status" style={{ margin: "0 0 10px", fontSize: "0.85rem", color: "var(--paper-dim)" }}>
          {note}
        </p>
      ) : null}
      <div
        ref={wrapRef}
        data-guide="sm-diagram"
        style={{ overflow: "auto", border: "1px solid var(--line)", borderRadius: 12, background: "var(--ink-2)", maxHeight: "78vh" }}
      >
        <div style={{ width: drawn.width * scale, height: drawn.height * scale }}>
          <div
            style={{ width: drawn.width, height: drawn.height, transform: `scale(${scale})`, transformOrigin: "0 0" }}
            dangerouslySetInnerHTML={{ __html: drawn.html }}
          />
        </div>
      </div>
    </section>
  );
}

export function PromptPanel({ data }: { data: SystemsMapData }) {
  const prompt = useMemo(() => buildSystemsMapPrompt(data), [data]);
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  const preRef = useRef<HTMLPreElement>(null);
  const [open, setOpen] = useState(false);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setState("ok");
    } catch {
      setOpen(true);
      setState("fail");
      setTimeout(() => {
        if (!preRef.current) return;
        const range = document.createRange();
        range.selectNodeContents(preRef.current);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }, 0);
    }
  }

  return (
    <section className="card" data-guide="sm-prompt" style={{ marginTop: 20 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
        <div style={{ maxWidth: 640 }}>
          <h2 style={{ margin: "0 0 4px", fontSize: "1.05rem", fontWeight: 600 }}>Draw it somewhere else</h2>
          <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--paper-dim)", lineHeight: 1.55 }}>
            Copy this prompt into another AI to draw the same map in its own style. It has names, providers and dates only, never a key.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn btn-ghost" style={small} onClick={() => setOpen(!open)}>
            {open ? "Hide prompt" : "Show prompt"}
          </button>
          <button type="button" className="btn btn-amber" style={small} onClick={onCopy}>
            {state === "ok" ? "Copied" : "Copy prompt for another AI"}
          </button>
        </div>
      </div>
      {state === "fail" ? (
        <p role="status" style={{ margin: "10px 0 0", fontSize: "0.85rem", color: "var(--paper-dim)" }}>
          Your browser didn&rsquo;t allow copying. The prompt is selected below: press Ctrl+C (⌘C on a Mac).
        </p>
      ) : null}
      {open ? (
        <pre
          ref={preRef}
          className="mono"
          style={{ margin: "12px 0 0", maxHeight: 320, overflow: "auto", whiteSpace: "pre-wrap", fontSize: "0.78rem", lineHeight: 1.5, padding: 12, border: "1px solid var(--line)", borderRadius: 8, background: "var(--ink-2)" }}
        >
          {prompt}
        </pre>
      ) : null}
    </section>
  );
}

function DiffView({ diff, from }: { diff: MapDiff; from: string }) {
  const none = !diff.added.length && !diff.removed.length && !diff.changed.length;
  const block = (title: string, items: string[], colour: string) =>
    items.length ? (
      <div style={{ marginTop: 10 }}>
        <div style={{ fontSize: "0.78rem", textTransform: "uppercase", letterSpacing: "0.04em", color: colour }}>
          {title} ({items.length})
        </div>
        <ul style={{ margin: "4px 0 0", paddingLeft: 18, listStyleType: "disc", fontSize: "0.88rem", lineHeight: 1.6 }}>
          {items.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
    ) : null;
  return (
    <div data-guide="sm-diff" style={{ marginTop: 10, padding: 12, border: "1px solid var(--line)", borderRadius: 8, background: "var(--ink-2)" }}>
      <div style={{ fontSize: "0.88rem", color: "var(--paper-dim)" }}>What changed between {from} and now</div>
      {none ? <p style={{ margin: "8px 0 0", fontSize: "0.88rem" }}>Nothing. The map is the same.</p> : null}
      {block("Added", diff.added, "#3f9f5a")}
      {block("Removed", diff.removed, "#d64545")}
      {block("Changed", diff.changed, "#d88a1c")}
    </div>
  );
}

function AddPanel({ workspace, onDone }: { workspace: string; onDone: (msg: string) => void }) {
  const [mode, setMode] = useState<"upload" | "paste">("upload");
  const [label, setLabel] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setBusy(true);
    setError("");
    try {
      if (mode === "paste") {
        await post({ action: "paste", workspace, text, label });
      } else {
        if (!file) throw new Error("Choose a picture or PDF first.");
        if (file.size > 10 * 1024 * 1024) throw new Error("That file is over 10 MB. Export a smaller picture or PDF.");
        const link = await post({ action: "upload-url", workspace, fileType: file.type, fileSize: file.size });
        const { error: upErr } = await createClient()
          .storage.from("systems-maps")
          .uploadToSignedUrl(String(link.path), String(link.token), file, { contentType: file.type });
        if (upErr) throw new Error("The upload didn't finish. Try again.");
        await post({ action: "attach", workspace, path: link.path, fileName: file.name, label });
      }
      onDone(mode === "paste" ? "Added the pasted map to the history." : "Added the file to the history.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ui-inputs" data-guide="sm-add" style={{ marginTop: 12, padding: 14, border: "1px solid var(--line)", borderRadius: 10 }}>
      <div role="tablist" style={{ display: "flex", gap: 6, marginBottom: 10 }}>
        {(["upload", "paste"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            className="btn btn-ghost"
            style={{ ...small, background: mode === m ? "var(--surface-2)" : undefined }}
            onClick={() => setMode(m)}
          >
            {m === "upload" ? "Upload a picture or PDF" : "Paste text"}
          </button>
        ))}
      </div>
      <p style={{ margin: "0 0 10px", fontSize: "0.85rem", color: "var(--paper-dim)", lineHeight: 1.55 }}>
        {mode === "upload"
          ? "A map drawn in another tool or by another AI. PNG, JPEG, WebP or PDF, up to 10 MB. Kept privately: only you, the workspace owner and their admins can open it."
          : "A description of the setup from elsewhere, such as another AI's answer or your own notes. Up to 20,000 characters."}
      </p>
      {mode === "upload" ? (
        <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      ) : (
        <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the map's text here" maxLength={20000} />
      )}
      <input
        type="text"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="Label (optional), e.g. Drawn by ChatGPT, December"
        maxLength={120}
        style={{ marginTop: 8 }}
      />
      {error ? (
        <p role="alert" style={{ margin: "8px 0 0", fontSize: "0.85rem", color: "#d64545" }}>
          {error}
        </p>
      ) : null}
      <div style={{ marginTop: 10 }}>
        <button type="button" className="btn btn-amber" style={small} disabled={busy} onClick={submit}>
          {busy ? "Adding…" : "Add to history"}
        </button>
      </div>
    </div>
  );
}

export function SystemsMapClient({
  workspaces,
  workspaceId,
  current,
  snapshots,
  full,
  initialCompare = null,
}: {
  workspaces: Workspace[];
  workspaceId: string;
  current: SystemsMapData;
  snapshots: Snapshot[];
  full: boolean;
  /** The guide's screenshot opens with a comparison showing. */
  initialCompare?: string | null;
}) {
  const router = useRouter();
  const [viewing, setViewing] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string | null>(initialCompare);
  const [showText, setShowText] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const viewed = snapshots.find((s) => s.id === viewing && s.data);
  const shown = viewed?.data ?? current;
  const compared = snapshots.find((s) => s.id === comparing && s.data);
  const diff = useMemo(() => (compared?.data ? diffMaps(compared.data, current) : null), [compared, current]);
  const shownLabel = viewed ? `${viewed.label ?? KIND[viewed.kind] + " snapshot"}, ${fmt(viewed.created_at)}` : undefined;

  async function act(key: string, fn: () => Promise<string | void>) {
    setBusy(key);
    setMessage("");
    try {
      const msg = await fn();
      if (msg) setMessage(msg);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  }

  const save = () =>
    act("save", async () => {
      await post({ action: "save", workspace: workspaceId, label });
      setLabel("");
      router.refresh();
      return "Saved. It's at the top of the history.";
    });

  const openFile = (id: string) =>
    act(id, async () => {
      const w = window.open("", "_blank");
      const { url } = await post({ action: "file", id });
      if (w) w.location.href = String(url);
      else window.location.href = String(url);
    });

  const remove = (s: Snapshot) => {
    if (!window.confirm("Delete this from the history? This can't be undone.")) return;
    void act(s.id, async () => {
      await post({ action: "delete", id: s.id });
      if (viewing === s.id) setViewing(null);
      if (comparing === s.id) setComparing(null);
      router.refresh();
      return "Deleted.";
    });
  };

  return (
    <>
      {workspaces.length > 1 ? (
        <div className="ui-inputs" data-guide="sm-workspace" style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16, maxWidth: 520 }}>
          <label htmlFor="sm-ws" style={{ fontSize: "0.88rem", color: "var(--paper-dim)", whiteSpace: "nowrap" }}>
            Workspace
          </label>
          <select
            id="sm-ws"
            value={workspaceId}
            onChange={(e) => {
              setViewing(null);
              setComparing(null);
              router.push(`/dashboard/systems-map?workspace=${encodeURIComponent(e.target.value)}`);
            }}
          >
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.email}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {!full ? (
        <p className="card" style={{ margin: "0 0 16px", fontSize: "0.88rem", color: "var(--paper-dim)", lineHeight: 1.55 }}>
          This shows what was shared with you. The workspace owner and their admins also see its websites and the map&rsquo;s history.
        </p>
      ) : null}

      {viewed ? (
        <div
          role="status"
          className="card"
          style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, justifyContent: "space-between", marginBottom: 12, padding: "10px 14px", borderColor: "#d88a1c" }}
        >
          <span style={{ fontSize: "0.9rem" }}>
            Showing the map as it was on <When iso={viewed.data!.generatedAt} withTime />
            {viewed.label ? ` (${viewed.label})` : ""}.
          </span>
          <button type="button" className="btn btn-ghost" style={small} onClick={() => setViewing(null)}>
            Back to now
          </button>
        </div>
      ) : null}

      <MapCanvas data={shown} label={shownLabel} />
      <PromptPanel data={shown} />

      {full ? (
        <section className="card" data-guide="sm-history" style={{ marginTop: 20 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 10, justifyContent: "space-between" }}>
            <div style={{ maxWidth: 560 }}>
              <h2 style={{ margin: "0 0 4px", fontSize: "1.05rem", fontWeight: 600 }}>History</h2>
              <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--paper-dim)", lineHeight: 1.55 }}>
                A snapshot is saved automatically at the start of every month. Save one yourself before a big change, or add a map
                made elsewhere.
              </p>
            </div>
            <div className="ui-inputs" data-guide="sm-save" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Label (optional)"
                maxLength={120}
                style={{ width: 200 }}
              />
              <button type="button" className="btn btn-amber" style={small} disabled={busy !== null} onClick={save}>
                {busy === "save" ? "Saving…" : "Save snapshot"}
              </button>
              <button type="button" className="btn btn-ghost" style={small} onClick={() => setAdding(!adding)}>
                {adding ? "Close" : "Add a map from elsewhere"}
              </button>
            </div>
          </div>
          {adding ? (
            <AddPanel
              workspace={workspaceId}
              onDone={(msg) => {
                setAdding(false);
                setMessage(msg);
                router.refresh();
              }}
            />
          ) : null}
          {message ? (
            <p role="status" style={{ margin: "10px 0 0", fontSize: "0.85rem", color: "var(--paper-dim)" }}>
              {message}
            </p>
          ) : null}

          {snapshots.length === 0 ? (
            <p style={{ margin: "16px 0 0", fontSize: "0.9rem", color: "var(--paper-dim)" }}>
              Nothing saved yet. UnyBase saves one automatically each month, or save one now to start the history.
            </p>
          ) : (
            <ul style={{ listStyle: "none", margin: "14px 0 0", padding: 0 }}>
              {snapshots.map((s, i) => (
                <li key={s.id} data-guide={i === 0 ? "sm-snapshot" : undefined} style={{ borderTop: "1px solid var(--line)", padding: "10px 0" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: "0.92rem" }}>
                        <span
                          style={{
                            display: "inline-block",
                            fontSize: "0.72rem",
                            padding: "1px 8px",
                            borderRadius: 999,
                            border: "1px solid var(--line)",
                            color: "var(--paper-dim)",
                            marginRight: 8,
                          }}
                        >
                          {KIND[s.kind]}
                        </span>
                        <When iso={s.created_at} withTime />
                        {s.label ? <span style={{ color: "var(--paper-dim)" }}> · {s.label}</span> : null}
                      </div>
                      <div style={{ fontSize: "0.8rem", color: "var(--muted)", marginTop: 2 }}>
                        {s.kind === "monthly" ? "Taken automatically" : `Added by ${s.created_by_email ?? "someone no longer on UnyBase"}`}
                        {s.kind === "upload" && s.file_name ? ` · ${s.file_name}` : ""}
                      </div>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {s.data ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={small}
                            onClick={() => {
                              setViewing(viewing === s.id ? null : s.id);
                              window.scrollTo({ top: 0, behavior: "smooth" });
                            }}
                          >
                            {viewing === s.id ? "Showing" : "View"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={small}
                            data-guide={comparing === s.id ? "sm-compare" : undefined}
                            onClick={() => setComparing(comparing === s.id ? null : s.id)}
                          >
                            {comparing === s.id ? "Hide changes" : "Compare with now"}
                          </button>
                        </>
                      ) : null}
                      {s.kind === "upload" ? (
                        <button type="button" className="btn btn-ghost" style={small} disabled={busy === s.id} onClick={() => openFile(s.id)}>
                          Open file
                        </button>
                      ) : null}
                      {s.kind === "paste" ? (
                        <button type="button" className="btn btn-ghost" style={small} onClick={() => setShowText(showText === s.id ? null : s.id)}>
                          {showText === s.id ? "Hide text" : "Show text"}
                        </button>
                      ) : null}
                      {s.canDelete ? (
                        <button type="button" className="btn btn-ghost" style={small} disabled={busy === s.id} onClick={() => remove(s)}>
                          Delete
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {comparing === s.id && diff && s.data ? <DiffView diff={diff} from={fmt(s.data.generatedAt)} /> : null}
                  {showText === s.id && s.note ? (
                    <pre
                      style={{
                        margin: "10px 0 0",
                        maxHeight: 320,
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                        fontSize: "0.82rem",
                        lineHeight: 1.5,
                        padding: 12,
                        border: "1px solid var(--line)",
                        borderRadius: 8,
                        background: "var(--ink-2)",
                      }}
                    >
                      {s.note}
                    </pre>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </>
  );
}

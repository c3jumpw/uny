"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  BACKEND_MAP_CSS,
  buildStandaloneHtml,
  prettyDate,
  renderMapHtml,
  type BackendMap,
} from "@/lib/backendMapRender";

// Admin → Backend map: the picture, with zoom and export, and the prompt
// that lets an AI refresh it. The drawing itself comes from
// src/lib/backendMapRender.ts, the same code that writes the exported
// .html file and the printed PDF, so all three always agree.

const small = { padding: "6px 12px", fontSize: "0.82rem" } as const;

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

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function BackendMapView({ map }: { map: BackendMap }) {
  const html = useMemo(() => renderMapHtml(map), [map]);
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

  const fit = Math.max(0.2, Math.min(1, (width - 2) / map.canvas.w));
  const scale = zoom === "fit" ? fit : zoom;
  const step = (f: number) => setZoom(Math.max(0.2, Math.min(2, Math.round(scale * f * 100) / 100)));

  const exportedOn = () => new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  function exportHtml() {
    download(
      `unybase-backend-map-${map.meta.checkedOn}.html`,
      buildStandaloneHtml(map, { exportedOn: exportedOn() }),
      "text/html"
    );
    setNote("Saved as an .html file. It opens in any browser, with no connection needed.");
  }

  function exportPdf() {
    const w = window.open("", "_blank");
    if (!w) {
      setNote("Your browser blocked the print window. Allow pop-ups for this site, then try again.");
      return;
    }
    w.document.open();
    w.document.write(buildStandaloneHtml(map, { print: true, exportedOn: exportedOn() }));
    w.document.close();
    setNote("In the print window that opened, choose “Save as PDF” as the printer.");
  }

  return (
    <section aria-label="Backend map">
      <style dangerouslySetInnerHTML={{ __html: BACKEND_MAP_CSS }} />
      <div
        data-guide="map-tools"
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 10 }}
      >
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
        <button type="button" className="btn btn-ghost" style={small} onClick={() => setZoom(1)}>
          Actual size
        </button>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-ghost" style={small} onClick={exportHtml}>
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
        data-guide="map-diagram"
        style={{
          overflow: "auto",
          border: "1px solid var(--line)",
          borderRadius: 12,
          background: "var(--ink-2)",
          maxHeight: "78vh",
        }}
      >
        <div style={{ width: map.canvas.w * scale, height: map.canvas.h * scale }}>
          <div
            style={{ width: map.canvas.w, height: map.canvas.h, transform: `scale(${scale})`, transformOrigin: "0 0" }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      </div>
      <p style={{ margin: "8px 0 0", fontSize: "0.8rem", color: "var(--muted)" }}>
        Checked on {prettyDate(map.meta.checkedOn)} against commit <span className="mono">{map.meta.commit}</span>.
      </p>
    </section>
  );
}

export function UpdatePromptPanel({ prompt }: { prompt: string }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  const preRef = useRef<HTMLPreElement>(null);

  async function onCopy() {
    const ok = await copy(prompt);
    if (!ok && preRef.current) {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(preRef.current);
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    setState(ok ? "ok" : "fail");
    setTimeout(() => setState("idle"), 2500);
  }

  return (
    <section className="card" data-guide="map-prompt" style={{ marginTop: 24 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, marginBottom: 6 }}>
        <h2 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600, flex: 1 }}>Update this map with an AI</h2>
        <button type="button" className="btn btn-amber" style={small} onClick={onCopy}>
          {state === "ok" ? "Copied" : state === "fail" ? "Select and copy" : "Copy prompt"}
        </button>
      </div>
      <p style={{ margin: "0 0 12px", color: "var(--paper-dim)", maxWidth: 760, lineHeight: 1.6, fontSize: "0.92rem" }}>
        After you change how UnyBase is wired, paste this into Claude (or any AI that can open the repo). It re-checks the
        code and the live setup, edits <span className="mono">app/src/lib/backendMap.json</span>, and the build check
        confirms every API route and setting is still on the map.
      </p>
      <pre
        ref={preRef}
        className="mono"
        tabIndex={0}
        aria-label="Update prompt"
        style={{
          margin: 0,
          maxHeight: 260,
          overflow: "auto",
          padding: 14,
          borderRadius: 8,
          border: "1px solid var(--line)",
          background: "var(--ink)",
          color: "var(--paper-dim)",
          fontSize: "0.78rem",
          lineHeight: 1.55,
          whiteSpace: "pre-wrap",
        }}
      >
        {prompt}
      </pre>
    </section>
  );
}

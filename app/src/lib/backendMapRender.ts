// Draws the backend map (src/lib/backendMap.json) as plain HTML + one SVG,
// so the same picture appears on Admin → Backend map, in the exported
// .html file and in the printed PDF. No browser APIs, no libraries: a
// string in, a string out, which also makes it easy to test.
//
// Everything on the canvas is placed in the JSON by x, y, w and h. The
// only thing worked out here is each arrow's route, from the two boxes
// it joins and the sides it leaves and enters.

export type Side = "top" | "right" | "bottom" | "left";
export type NodeKind = "plain" | "vercel" | "supabase" | "outside";

export type MapNode = {
  id: string;
  kind: NodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  text: string;
};
export type MapZone = { id: string; x: number; y: number; w: number; h: number; title: string };
export type MapEdge = {
  from: string;
  to: string;
  fromSide: Side;
  toSide: Side;
  label?: string;
  dashed?: boolean;
};
export type MapRoute = { path: string; who: string; uses: string; callsOut: string };
export type MapSetting = { name: string; what: string; state: string; readByApp?: boolean };

export type BackendMap = {
  meta: { title: string; summary: string; checkedOn: string; commit: string; liveSources: string[] };
  canvas: { w: number; h: number };
  intro: { x: number; y: number; w: number };
  key: { x: number; y: number; w: number; h: number; items: Array<{ kind: NodeKind | "auto"; label: string }> };
  zones: MapZone[];
  nodes: MapNode[];
  edges: MapEdge[];
  notes: { x: number; y: number; w: number; h: number; title: string; items: Array<{ title: string; text: string }> };
  routes: MapRoute[];
  settings: MapSetting[];
};

type Rect = { x: number; y: number; w: number; h: number };
type Pt = [number, number];

export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function prettyDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function anchor(r: Rect, side: Side): Pt {
  switch (side) {
    case "right":
      return [r.x + r.w, r.y + r.h / 2];
    case "left":
      return [r.x, r.y + r.h / 2];
    case "top":
      return [r.x + r.w / 2, r.y];
    default:
      return [r.x + r.w / 2, r.y + r.h];
  }
}

const isSideways = (s: Side) => s === "left" || s === "right";

// Right-angle legs, or one straight line when the two ends are within
// 44 units of lining up. Arrows that leave the same box downwards share
// their first leg and their middle leg, which draws a clean fan-out.
export function route(a: Rect, as: Side, b: Rect, bs: Side): Pt[] {
  const p = anchor(a, as);
  const q = anchor(b, bs);
  if (isSideways(as) && isSideways(bs)) {
    if (Math.abs(p[1] - q[1]) < 44) {
      const y = (p[1] + q[1]) / 2;
      return [[p[0], y], [q[0], y]];
    }
    const mx = (p[0] + q[0]) / 2;
    return [p, [mx, p[1]], [mx, q[1]], q];
  }
  if (!isSideways(as) && !isSideways(bs)) {
    if (Math.abs(p[0] - q[0]) < 44) {
      const x = (p[0] + q[0]) / 2;
      return [[x, p[1]], [x, q[1]]];
    }
    const my = (p[1] + q[1]) / 2;
    return [p, [p[0], my], [q[0], my], q];
  }
  return isSideways(as) ? [p, [q[0], p[1]], q] : [p, [p[0], q[1]], q];
}

function labelSpot(pts: Pt[]): Pt {
  let best = 0;
  let spot: Pt = pts[0];
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.abs(pts[i + 1][0] - pts[i][0]) + Math.abs(pts[i + 1][1] - pts[i][1]);
    if (len > best) {
      best = len;
      spot = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2];
    }
  }
  return spot;
}

const box = (r: Rect) => `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;

export function renderMapHtml(map: BackendMap): string {
  const rects = new Map<string, Rect>();
  for (const z of map.zones) rects.set(z.id, z);
  for (const n of map.nodes) rects.set(n.id, n);

  const out: string[] = [];
  out.push(`<div class="bm-stage" style="width:${map.canvas.w}px;height:${map.canvas.h}px">`);

  // Title and summary, top left.
  const checked = `Checked against the code (main, commit ${esc(map.meta.commit)}) and the live Vercel and Supabase settings on ${esc(prettyDate(map.meta.checkedOn))}.`;
  out.push(
    `<div class="bm-intro" style="left:${map.intro.x}px;top:${map.intro.y}px;width:${map.intro.w}px">` +
      `<h2>${esc(map.meta.title)}</h2><p>${esc(map.meta.summary)}</p><p class="bm-checked">${checked}</p></div>`
  );

  // Key.
  const k = map.key;
  out.push(`<div class="bm-zone bm-key" data-bm="key" style="${box(k)}"><span class="bm-zone-title">Key</span><ul>`);
  for (const it of k.items) {
    const swatch =
      it.kind === "auto"
        ? `<svg class="bm-auto" width="28" height="12" viewBox="0 0 28 12" aria-hidden="true"><path d="M1 6H20" class="bm-edge bm-dash"/><path d="M18 1.5L26 6L18 10.5Z" class="bm-head"/></svg>`
        : `<i class="bm-swatch bm-${it.kind}"></i>`;
    out.push(`<li>${swatch}<span>${esc(it.label)}</span></li>`);
  }
  out.push(`</ul></div>`);

  // Zones, then boxes.
  for (const z of map.zones) {
    out.push(`<div class="bm-zone" data-bm="${esc(z.id)}" style="${box(z)}"><span class="bm-zone-title">${esc(z.title)}</span></div>`);
  }
  const n = map.notes;
  out.push(`<div class="bm-zone bm-notes" data-bm="notes" style="${box(n)}"><span class="bm-zone-title">${esc(n.title)}</span>`);
  for (const it of n.items) out.push(`<p><b>${esc(it.title)}</b> ${esc(it.text)}</p>`);
  out.push(`</div>`);
  for (const node of map.nodes) {
    out.push(
      `<div class="bm-node bm-${node.kind}" data-bm="${esc(node.id)}" style="${box(node)}">` +
        `<b>${esc(node.title)}</b><span>${esc(node.text)}</span></div>`
    );
  }

  // Arrows and their labels, drawn over the boxes.
  const paths: string[] = [];
  const labels: string[] = [];
  for (const e of map.edges) {
    const a = rects.get(e.from);
    const b = rects.get(e.to);
    if (!a || !b) continue;
    const pts = route(a, e.fromSide, b, e.toSide);
    paths.push(
      `<path class="bm-edge${e.dashed ? " bm-dash" : ""}" marker-end="url(#bm-head)" d="${pts
        .map((p, i) => `${i ? "L" : "M"}${Math.round(p[0] * 10) / 10} ${Math.round(p[1] * 10) / 10}`)
        .join(" ")}"/>`
    );
    if (e.label) {
      const [lx, ly] = labelSpot(pts);
      labels.push(`<span class="bm-label" style="left:${lx}px;top:${ly}px">${esc(e.label)}</span>`);
    }
  }
  out.push(
    `<svg class="bm-edges" width="${map.canvas.w}" height="${map.canvas.h}" viewBox="0 0 ${map.canvas.w} ${map.canvas.h}" aria-hidden="true">` +
      `<defs><marker id="bm-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse">` +
      `<path d="M0 0L10 5L0 10Z" class="bm-head"/></marker></defs>${paths.join("")}</svg>`
  );
  out.push(labels.join(""));
  out.push(`</div>`);
  return out.join("");
}

// Written against the app's own colour tokens (--ink, --surface, --line,
// --paper …), so on the page it follows the light and dark theme with no
// extra work; the exported file defines the same tokens itself.
export const BACKEND_MAP_CSS = `
.bm-stage{position:relative;font-family:"IBM Plex Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--paper);font-size:14px;line-height:1.5;text-align:left}
.bm-stage *{box-sizing:border-box}
.bm-intro{position:absolute}
.bm-intro h2{margin:0 0 8px;font-size:40px;line-height:1.15;font-weight:600;letter-spacing:-.01em}
.bm-intro p{margin:0 0 8px;font-size:16px;line-height:1.5;color:var(--paper-dim)}
.bm-intro .bm-checked{font-size:14px;color:var(--muted)}
.bm-zone{position:absolute;border:1px dashed var(--line-2);border-radius:14px;background:rgba(127,140,165,.06)}
.bm-zone-title{position:absolute;left:2px;top:-28px;font-size:14px;font-weight:600;color:var(--paper-dim);white-space:nowrap}
.bm-key,.bm-notes{background:var(--surface);border-style:solid;border-color:var(--line)}
.bm-key ul{list-style:none;margin:0;padding:18px 20px;display:flex;flex-direction:column;gap:8px}
.bm-key li{display:flex;align-items:center;gap:12px;font-size:14px}
.bm-swatch{display:inline-block;width:24px;height:24px;border-radius:6px;border:1px solid}
.bm-auto{flex:none;margin:0 -2px 0 0}
.bm-notes{padding:20px 24px;overflow:hidden}
.bm-notes p{margin:0 0 14px;font-size:14px;line-height:1.5;color:var(--paper-dim)}
.bm-notes p:last-child{margin-bottom:0}
.bm-notes b{color:var(--paper);font-weight:600}
.bm-node{position:absolute;padding:12px;border-radius:12px;border:1px solid var(--line-2);background:var(--surface-2);overflow:hidden}
.bm-node b{display:block;margin-bottom:2px;font-weight:600;color:var(--paper)}
.bm-node span{color:var(--paper-dim)}
.bm-plain{background:var(--surface);border-color:var(--line-2)}
.bm-vercel{background:rgba(110,160,235,.17);border-color:rgba(90,140,225,.6)}
.bm-supabase{background:rgba(76,195,138,.17);border-color:rgba(48,160,108,.6)}
.bm-outside{background:rgba(242,169,59,.19);border-color:rgba(217,133,16,.65)}
.bm-edges{position:absolute;left:0;top:0;pointer-events:none;overflow:visible}
.bm-edge{fill:none;stroke:var(--paper-dim);stroke-width:2;stroke-linejoin:round}
.bm-dash{stroke-dasharray:7 6}
.bm-head{fill:var(--paper-dim);stroke:none}
.bm-label{position:absolute;transform:translate(-50%,-50%);padding:1px 7px;border-radius:6px;border:1px solid var(--line);background:var(--ink);color:var(--paper-dim);font-size:12px;line-height:1.5;white-space:nowrap}
`;

export const LIGHT = `--ink:#f6f4f0;--ink-2:#ffffff;--surface:#ffffff;--surface-2:#f0eee9;--line:#ddd8ce;--line-2:#c9c2b4;--paper:#1b2434;--paper-dim:#4a5568;--muted:#6d7686`;
export const DARK = `--ink:#0a1220;--ink-2:#0f1a2e;--surface:#12203a;--surface-2:#182a4a;--line:#24365a;--line-2:#2f4470;--paper:#ede7dd;--paper-dim:#b7c2d4;--muted:#8a97ae`;

// A single self-contained .html file: no network, no scripts needed to
// read it. `print` adds a print stylesheet and opens the print dialog,
// which is how the PDF is made ("Save as PDF").
export function buildStandaloneHtml(map: BackendMap, opts: { print?: boolean; exportedOn?: string } = {}): string {
  const stage = renderMapHtml(map);
  const foot = opts.exportedOn ? `Exported from UnyBase Admin on ${esc(opts.exportedOn)}.` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(map.meta.title)}</title>
<style>
:root{${LIGHT};color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{${DARK}}}
html,body{margin:0;padding:0}
body{background:var(--ink);color:var(--paper);font-family:"IBM Plex Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.bm-page{padding:16px}
.bm-fit{position:relative;overflow:hidden}
.bm-fit .bm-stage{position:absolute;left:0;top:0;transform-origin:0 0}
.bm-foot{margin:12px 0 0;font-size:12px;color:var(--muted)}
${BACKEND_MAP_CSS}
@page{size:landscape;margin:10mm}
@media print{
  :root{${LIGHT}}
  body{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .bm-page{padding:0}
  .bm-fit{width:960px!important;height:700px!important}
  .bm-fit .bm-stage{transform:scale(.5)!important}
}
</style>
</head>
<body>
<div class="bm-page">
<div class="bm-fit" id="bm-fit">${stage}</div>
${foot ? `<p class="bm-foot">${foot}</p>` : ""}
</div>
<script>
(function(){
  var fit=document.getElementById('bm-fit'),s=fit.querySelector('.bm-stage');
  var W=${map.canvas.w},H=${map.canvas.h};
  function f(){var k=Math.min(1,(document.documentElement.clientWidth-32)/W);s.style.transform='scale('+k+')';fit.style.width=W*k+'px';fit.style.height=H*k+'px';}
  f();window.addEventListener('resize',f);
  ${opts.print ? "window.addEventListener('load',function(){setTimeout(function(){window.print();},400);});" : ""}
})();
</script>
</body>
</html>
`;
}

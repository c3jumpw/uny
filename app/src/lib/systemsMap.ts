// Systems map: how a workspace's apps connect to the services and
// accounts behind them, drawn from what's already in UnyBase (vault
// credentials, domains, licensed websites). No keys are ever part of it.
//
// Browser-safe and pure: the data shape stored in snapshots, the layout,
// the HTML/SVG drawing (same output on the page, in the exported .html
// and in print/PDF), the prompt for another AI, the text summary used by
// the Claude connector, and the comparison between two snapshots.

import { DARK, LIGHT, esc } from "./backendMapRender";

// ---- Data (what a snapshot stores) ----

export type MapHealth = "healthy" | "degraded" | "failed" | "unknown";

export type SysCredential = {
  id: string;
  name: string;
  provider: string;
  system: string | null;
  ownership: "agency" | "client";
  account: string | null;
  health: MapHealth;
  expiresAt: string | null;
};

export type SysDomain = {
  id: string;
  name: string;
  system: string | null;
  registrar: string | null;
  registrarAccount: string | null;
  dns: string | null;
  dnsAccount: string | null;
  expiresAt: string | null;
  sslExpiresAt: string | null;
  ownership: "agency" | "client";
};

export type SysSite = { id: string; name: string; domain: string | null; paused: boolean; revoked: boolean };

export type SystemsMapData = {
  version: 1;
  workspace: { id: string; email: string };
  generatedAt: string;
  credentials: SysCredential[];
  domains: SysDomain[];
  sites: SysSite[];
};

export const NO_SYSTEM = "Not assigned to a system";

// "Expires in 5 days" is counted from when the map was made, so an old
// snapshot reads as it did on the day, and the page draws the same
// thing on the server and in the browser.
export function asOf(data: SystemsMapData): number {
  return Date.parse(data.generatedAt) || Date.now();
}

// ---- Shaping ----

type Item =
  | { kind: "credential"; id: string; system: string; c: SysCredential }
  | { kind: "domain"; id: string; system: string; d: SysDomain }
  | { kind: "site"; id: string; system: string; s: SysSite };

type Account = { key: string; provider: string; name: string; ownership: Set<"agency" | "client">; items: string[] };
type Owner = "agency" | "client" | null;

function siteSystem(site: SysSite, data: SystemsMapData, systems: string[]): string {
  const host = (site.domain ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  if (host) {
    // Exact match first, then the closest parent domain.
    const d = [...data.domains]
      .sort((a, b) => b.name.length - a.name.length)
      .find((x) => host === x.name.toLowerCase() || host.endsWith("." + x.name.toLowerCase()));
    if (d) return d.system ?? NO_SYSTEM;
  }
  const byName = systems.find((s) => s.toLowerCase() === site.name.toLowerCase());
  return byName ?? NO_SYSTEM;
}

const WORST: MapHealth[] = ["failed", "degraded", "unknown", "healthy"];

function daysUntil(iso: string | null, now: number): number | null {
  if (!iso) return null;
  return Math.floor((Date.parse(iso) - now) / 86_400_000);
}

export function shape(data: SystemsMapData, now = asOf(data)) {
  const names = new Set<string>();
  for (const c of data.credentials) names.add(c.system?.trim() || NO_SYSTEM);
  for (const d of data.domains) names.add(d.system?.trim() || NO_SYSTEM);
  const named = Array.from(names).filter((n) => n !== NO_SYSTEM).sort((a, b) => a.localeCompare(b));
  const items: Item[] = [];
  for (const s of data.sites.filter((x) => !x.revoked)) items.push({ kind: "site", id: s.id, system: siteSystem(s, data, named), s });
  for (const c of [...data.credentials].sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name))) {
    items.push({ kind: "credential", id: c.id, system: c.system?.trim() || NO_SYSTEM, c });
  }
  for (const d of [...data.domains].sort((a, b) => a.name.localeCompare(b.name))) items.push({ kind: "domain", id: d.id, system: d.system?.trim() || NO_SYSTEM, d });

  const order = [...named, ...(items.some((i) => i.system === NO_SYSTEM) ? [NO_SYSTEM] : [])];
  for (const i of items) if (!order.includes(i.system)) order.splice(order.length - (order.at(-1) === NO_SYSTEM ? 1 : 0), 0, i.system);
  const systems = order.map((name) => {
    const own = items.filter((i) => i.system === name);
    // The system's colour is its worst item's.
    const health = own.map((i) => itemText(i, now).tone).sort((a, b) => WORST.indexOf(a) - WORST.indexOf(b))[0];
    return { name, items: own, health: health ?? ("unknown" as MapHealth) };
  });

  const accounts = new Map<string, Account>();
  // DNS accounts are linked without an owner: the vault records who owns
  // the registrar account, not the DNS one.
  const link = (provider: string, name: string, ownership: Owner, itemId: string) => {
    const key = `${provider.toLowerCase()}|${name.toLowerCase()}`;
    const a = accounts.get(key) ?? { key, provider, name, ownership: new Set(), items: [] };
    if (ownership) a.ownership.add(ownership);
    if (!a.items.includes(itemId)) a.items.push(itemId);
    accounts.set(key, a);
  };
  for (const c of data.credentials) if (c.account?.trim()) link(c.provider, c.account.trim(), c.ownership, c.id);
  for (const d of data.domains) {
    if (d.registrar?.trim()) link(d.registrar.trim(), d.registrarAccount?.trim() || "account not named", d.ownership, d.id);
    if (d.dns?.trim() && d.dns.trim().toLowerCase() !== (d.registrar ?? "").trim().toLowerCase()) {
      link(d.dns.trim(), d.dnsAccount?.trim() || "DNS, account not named", null, d.id);
    }
  }

  return { systems, accounts: Array.from(accounts.values()), now };
}

// ---- Layout ----

const COL = { sysX: 24, sysW: 250, itemX: 330, itemW: 380, accX: 790, accW: 300 };
const ITEM_H = 60;
const ITEM_GAP = 10;
const GROUP_GAP = 30;
const ACC_H = 56;
const ACC_GAP = 12;
const TOP = 64;
const LEGEND_H = 72;

export type Placed = { id: string; x: number; y: number; w: number; h: number };

export function layout(data: SystemsMapData, now = asOf(data)) {
  const s = shape(data, now);
  const sysBoxes: Array<Placed & { name: string; health: MapHealth; counts: string }> = [];
  const itemBoxes: Array<Placed & { item: Item }> = [];
  let y = TOP;
  for (const sys of s.systems) {
    const start = y;
    for (const item of sys.items) {
      itemBoxes.push({ id: item.id, x: COL.itemX, y, w: COL.itemW, h: ITEM_H, item });
      y += ITEM_H + ITEM_GAP;
    }
    const end = Math.max(y - ITEM_GAP, start + ITEM_H);
    const n = (k: Item["kind"]) => sys.items.filter((i) => i.kind === k).length;
    const counts = [
      n("site") ? `${n("site")} website${n("site") > 1 ? "s" : ""}` : "",
      n("credential") ? `${n("credential")} credential${n("credential") > 1 ? "s" : ""}` : "",
      n("domain") ? `${n("domain")} domain${n("domain") > 1 ? "s" : ""}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    sysBoxes.push({ id: `sys:${sys.name}`, x: COL.sysX, y: start, w: COL.sysW, h: end - start, name: sys.name, health: sys.health, counts });
    y = end + GROUP_GAP;
  }
  const itemsEnd = y - GROUP_GAP;

  // Accounts sit level with the items that use them, pushed apart so
  // they never overlap.
  const centre = new Map(itemBoxes.map((b) => [b.id, b.y + b.h / 2]));
  const wanted = s.accounts
    .map((a) => {
      const ys = a.items.map((i) => centre.get(i)).filter((v): v is number => v !== undefined);
      return { a, target: ys.length ? ys.reduce((p, v) => p + v, 0) / ys.length - ACC_H / 2 : TOP };
    })
    .sort((p, q) => p.target - q.target || p.a.provider.localeCompare(q.a.provider));
  const accBoxes: Array<Placed & { account: Account }> = [];
  let floor = TOP;
  for (const w of wanted) {
    const ay = Math.max(w.target, floor);
    accBoxes.push({ id: `acc:${w.a.key}`, x: COL.accX, y: ay, w: COL.accW, h: ACC_H, account: w.a });
    floor = ay + ACC_H + ACC_GAP;
  }
  const height = Math.max(itemsEnd, floor - ACC_GAP, TOP + ITEM_H) + LEGEND_H;
  return { width: COL.accX + COL.accW + 24, height, systems: sysBoxes, items: itemBoxes, accounts: accBoxes, now };
}

// ---- Drawing ----

const HEALTH_LABEL: Record<MapHealth, string> = { healthy: "Healthy", degraded: "Degraded", failed: "Failed", unknown: "Not checked" };

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function itemText(item: Item, now: number): { title: string; sub: string; tone: MapHealth; kindLabel: string } {
  if (item.kind === "credential") {
    const c = item.c;
    const d = daysUntil(c.expiresAt, now);
    const exp = d === null ? "" : d < 0 ? ` · expired ${-d}d ago` : d <= 30 ? ` · expires in ${d}d` : "";
    const tone: MapHealth = d !== null && d <= 7 && c.health === "healthy" ? "degraded" : c.health;
    return { kindLabel: c.provider, title: c.name, sub: `${HEALTH_LABEL[c.health]} · ${c.ownership} account${exp}`, tone };
  }
  if (item.kind === "domain") {
    const d = item.d;
    const days = daysUntil(d.expiresAt, now);
    const ssl = daysUntil(d.sslExpiresAt, now);
    const bits = [d.registrar ? `Registrar ${d.registrar}` : "Registrar not set"];
    if (d.expiresAt) bits.push(days !== null && days < 0 ? `expired ${fmtDate(d.expiresAt)}` : `renews ${fmtDate(d.expiresAt)}`);
    if (ssl !== null && ssl <= 14) bits.push(ssl < 0 ? "SSL expired" : `SSL ends in ${ssl}d`);
    const tone: MapHealth = (days !== null && days <= 14) || (ssl !== null && ssl <= 7) ? (days !== null && days < 0 ? "failed" : "degraded") : "healthy";
    return { kindLabel: "Domain", title: d.name, sub: bits.join(" · "), tone };
  }
  const s = item.s;
  return {
    kindLabel: "Website",
    title: s.name,
    sub: `${s.domain ?? "no domain"} · licence ${s.paused ? "paused" : "active"}`,
    tone: s.paused ? "failed" : "healthy",
  };
}

export const SYSTEMS_MAP_CSS = `
.sm-stage{position:relative;font-family:"IBM Plex Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--paper);font-size:13px;line-height:1.35;text-align:left}
.sm-stage *{box-sizing:border-box}
.sm-col{position:absolute;top:22px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.sm-box{position:absolute;border:1px solid var(--line);border-radius:10px;background:var(--surface);padding:8px 12px;overflow:hidden}
.sm-box .t{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sm-box .s{font-size:12px;color:var(--paper-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sm-box .k{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-right:6px}
.sm-sys{background:var(--surface-2);border-width:1px 1px 1px 4px}
.sm-sys .t{white-space:normal;font-size:15px}
.sm-sys .s{white-space:normal}
.sm-item{border-left-width:4px}
.sm-acc{border-style:dashed}
.sm-healthy{border-left-color:#3f9f5a}
.sm-degraded{border-left-color:#d88a1c}
.sm-failed{border-left-color:#d64545}
.sm-unknown{border-left-color:#8a97ae}
.sm-pill{display:inline-block;font-size:10px;padding:0 6px;border-radius:999px;border:1px solid var(--line);color:var(--paper-dim);margin-left:6px;vertical-align:1px}
.sm-svg{position:absolute;left:0;top:0;pointer-events:none;overflow:visible}
.sm-svg path{fill:none;stroke:var(--line-2);stroke-width:1.5}
.sm-empty{position:absolute;left:24px;top:64px;color:var(--paper-dim)}
.sm-legend{position:absolute;left:24px;display:flex;flex-wrap:wrap;gap:6px 18px;font-size:12px;color:var(--paper-dim)}
.sm-legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:6px;vertical-align:-2px;border:1px solid var(--line)}
.sm-legend .acc{background:var(--surface);border-style:dashed;width:18px}
`;

export function renderSystemsMapHtml(data: SystemsMapData, now = asOf(data)): { html: string; width: number; height: number } {
  const L = layout(data, now);
  if (!L.items.length) {
    return {
      html: `<div class="sm-stage" style="width:${L.width}px;height:160px"><div class="sm-empty">Nothing to map yet. Add credentials and domains in the vault, and give each a system.</div></div>`,
      width: L.width,
      height: 160,
    };
  }
  const parts: string[] = [];
  parts.push(`<div class="sm-col" style="left:${COL.sysX}px">Systems</div>`);
  parts.push(`<div class="sm-col" style="left:${COL.itemX}px">Websites, credentials and domains</div>`);
  parts.push(`<div class="sm-col" style="left:${COL.accX}px">Accounts</div>`);

  for (const b of L.systems) {
    parts.push(
      `<div class="sm-box sm-sys sm-${b.health}" data-sm="${esc(b.id)}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"><div class="t" title="${esc(b.name)}">${esc(b.name)}</div><div class="s">${esc(b.counts)}</div></div>`
    );
  }
  for (const b of L.items) {
    const t = itemText(b.item, now);
    parts.push(
      `<div class="sm-box sm-item sm-${t.tone}" data-sm="${esc(b.id)}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"><div class="t" title="${esc(t.kindLabel + " · " + t.title)}"><span class="k">${esc(t.kindLabel)}</span>${esc(t.title)}</div><div class="s" title="${esc(t.sub)}">${esc(t.sub)}</div></div>`
    );
  }
  for (const b of L.accounts) {
    const own = Array.from(b.account.ownership);
    const pill = own.length === 1 ? `<span class="sm-pill">${own[0]}</span>` : "";
    const used = b.account.items.length;
    parts.push(
      `<div class="sm-box sm-acc" data-sm="${esc(b.id)}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"><div class="t" title="${esc(b.account.provider)}">${esc(b.account.provider)}${pill}</div><div class="s" title="${esc(b.account.name)}">${esc(b.account.name)}${used > 1 ? ` · used ${used} times` : ""}</div></div>`
    );
  }

  const paths: string[] = [];
  const sysRight = COL.sysX + COL.sysW;
  for (const b of L.items) {
    const cy = b.y + b.h / 2;
    paths.push(`<path d="M${sysRight} ${cy} H${b.x}"/>`);
  }
  const itemById = new Map(L.items.map((b) => [b.id, b]));
  for (const a of L.accounts) {
    const ay = a.y + a.h / 2;
    for (const id of a.account.items) {
      const it = itemById.get(id);
      if (!it) continue;
      const iy = it.y + it.h / 2;
      const x1 = it.x + it.w;
      const x2 = a.x;
      const mid = (x1 + x2) / 2;
      paths.push(`<path d="M${x1} ${iy} C${mid} ${iy} ${mid} ${ay} ${x2} ${ay}"/>`);
    }
  }
  parts.push(
    `<div class="sm-legend" style="top:${L.height - LEGEND_H + 28}px"><span><i style="background:#3f9f5a"></i>Healthy</span><span><i style="background:#d88a1c"></i>Needs attention or expiring soon</span><span><i style="background:#d64545"></i>Failed, expired or paused</span><span><i style="background:#8a97ae"></i>Not checked yet</span><span><i class="acc"></i>Account</span><span><span class="sm-pill" style="margin:0 6px 0 0">agency</span>or<span class="sm-pill">client</span> who owns the account</span></div>`
  );
  const svg = `<svg class="sm-svg" width="${L.width}" height="${L.height}" viewBox="0 0 ${L.width} ${L.height}" aria-hidden="true">${paths.join("")}</svg>`;
  return { html: `<div class="sm-stage" style="width:${L.width}px;height:${L.height}px">${svg}${parts.join("")}</div>`, width: L.width, height: L.height };
}

export function buildStandaloneSystemsMap(data: SystemsMapData, opts: { print?: boolean; label?: string } = {}): string {
  const { html, width, height } = renderSystemsMapHtml(data);
  const title = `Systems map — ${data.workspace.email}`;
  const kPrint = Math.min(1, 1040 / width);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{${LIGHT};color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{${DARK}}}
html,body{margin:0;padding:0}
body{background:var(--ink);color:var(--paper);font-family:"IBM Plex Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.sm-page{padding:16px}
.sm-head h1{margin:0 0 4px;font-size:20px}
.sm-head p{margin:0 0 12px;font-size:13px;color:var(--paper-dim)}
.sm-fit{position:relative;overflow:hidden}
.sm-fit .sm-stage{position:absolute;left:0;top:0;transform-origin:0 0}
${SYSTEMS_MAP_CSS}
@page{size:landscape;margin:10mm}
@media print{
  :root{${LIGHT}}
  body{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .sm-page{padding:0}
  .sm-fit{width:${Math.round(width * kPrint)}px!important;height:${Math.round(height * kPrint)}px!important;overflow:visible}
  .sm-fit .sm-stage{transform:scale(${kPrint.toFixed(3)})!important}
}
</style>
</head>
<body>
<div class="sm-page">
<div class="sm-head"><h1>Systems map</h1><p>${esc(data.workspace.email)} · ${esc(opts.label ?? `as of ${fmtDate(data.generatedAt)}`)} · from UnyBase. No keys are included.</p></div>
<div class="sm-fit" id="sm-fit">${html}</div>
</div>
<script>
(function(){
  var fit=document.getElementById('sm-fit'),s=fit.querySelector('.sm-stage');
  var W=${width},H=${height};
  function f(){var k=Math.min(1,(document.documentElement.clientWidth-32)/W);s.style.transform='scale('+k+')';fit.style.width=W*k+'px';fit.style.height=H*k+'px';}
  f();window.addEventListener('resize',f);
  ${opts.print ? "window.addEventListener('load',function(){setTimeout(function(){window.print();},400);});" : ""}
})();
</script>
</body>
</html>
`;
}

// ---- Words: the summary for Claude and the prompt for another AI ----

export function systemsMapText(data: SystemsMapData, now = asOf(data)): string {
  const s = shape(data, now);
  const lines: string[] = [`Systems map for ${data.workspace.email} (as of ${fmtDate(data.generatedAt)}). No keys are included.`, ""];
  if (!s.systems.length) return lines.concat("Nothing to map yet: no credentials, domains or websites.").join("\n");
  for (const sys of s.systems) {
    lines.push(`System: ${sys.name}`);
    for (const i of sys.items) {
      const t = itemText(i, now);
      const acct = i.kind === "credential" && i.c.account ? ` (account ${i.c.account})` : "";
      lines.push(`  - ${t.kindLabel}: ${t.title}${acct} — ${t.sub}`);
    }
  }
  if (s.accounts.length) {
    lines.push("", "Accounts and what uses them:");
    const label = new Map<string, string>();
    for (const sys of s.systems) for (const i of sys.items) label.set(i.id, `${itemText(i, now).title} (${sys.name})`);
    for (const a of s.accounts) {
      const owner = a.ownership.size ? ` [${Array.from(a.ownership).join("/")} account]` : "";
      lines.push(`  - ${a.provider} · ${a.name}${owner}: ${a.items.map((id) => label.get(id) ?? id).join("; ")}`);
    }
  }
  return lines.join("\n");
}

export function buildSystemsMapPrompt(data: SystemsMapData, now = asOf(data)): string {
  return `Draw a clear, friendly diagram of the systems below, for a client or a colleague who isn't technical.

How to draw it:
- Systems (the client's apps and sites) on the left. Next to each system, the websites, credentials and domains it uses. On the right, the accounts those belong to.
- A line from each system to each of its items, and from each item to its account. When one account is used by several items, show it once with several lines.
- Colour each item by its status: green healthy, amber degraded or expiring soon, red failed or paused, grey not checked.
- Mark agency-owned and client-owned accounts differently, and add a small legend.
- Use the names exactly as written below and add nothing that isn't listed.
- If you can, make it an editable diagram rather than a generated picture so the labels stay exact. In Claude, ask for a whiteboard.

${systemsMapText(data, now)}
`;
}

// ---- Comparing two maps ----

export type MapDiff = { added: string[]; removed: string[]; changed: string[] };

export function diffMaps(before: SystemsMapData, after: SystemsMapData): MapDiff {
  const out: MapDiff = { added: [], removed: [], changed: [] };
  const sys = (s: string | null) => s?.trim() || NO_SYSTEM;

  const cb = new Map(before.credentials.map((c) => [c.id, c]));
  const ca = new Map(after.credentials.map((c) => [c.id, c]));
  for (const [id, c] of ca) if (!cb.has(id)) out.added.push(`${c.provider} credential "${c.name}" (${sys(c.system)})`);
  for (const [id, c] of cb) if (!ca.has(id)) out.removed.push(`${c.provider} credential "${c.name}" (${sys(c.system)})`);
  for (const [id, b] of cb) {
    const a = ca.get(id);
    if (!a) continue;
    const label = `${a.provider} "${a.name}"`;
    if (b.name !== a.name) out.changed.push(`${b.provider} "${b.name}" renamed to "${a.name}"`);
    if (sys(b.system) !== sys(a.system)) out.changed.push(`${label} moved from ${sys(b.system)} to ${sys(a.system)}`);
    if (b.health !== a.health) out.changed.push(`${label}: ${HEALTH_LABEL[b.health].toLowerCase()} → ${HEALTH_LABEL[a.health].toLowerCase()}`);
    if ((b.account ?? "") !== (a.account ?? "")) out.changed.push(`${label}: account ${b.account ?? "not named"} → ${a.account ?? "not named"}`);
    if (b.ownership !== a.ownership) out.changed.push(`${label}: ${b.ownership} account → ${a.ownership} account`);
    if ((b.expiresAt ?? "") !== (a.expiresAt ?? "")) {
      out.changed.push(`${label}: expiry ${b.expiresAt ? fmtDate(b.expiresAt) : "not set"} → ${a.expiresAt ? fmtDate(a.expiresAt) : "not set"}`);
    }
  }

  const db = new Map(before.domains.map((d) => [d.id, d]));
  const da = new Map(after.domains.map((d) => [d.id, d]));
  for (const [id, d] of da) if (!db.has(id)) out.added.push(`domain ${d.name} (${sys(d.system)})`);
  for (const [id, d] of db) if (!da.has(id)) out.removed.push(`domain ${d.name} (${sys(d.system)})`);
  for (const [id, b] of db) {
    const a = da.get(id);
    if (!a) continue;
    if (sys(b.system) !== sys(a.system)) out.changed.push(`${a.name} moved from ${sys(b.system)} to ${sys(a.system)}`);
    if ((b.registrar ?? "") !== (a.registrar ?? "")) out.changed.push(`${a.name}: registrar ${b.registrar ?? "not set"} → ${a.registrar ?? "not set"}`);
    if ((b.expiresAt ?? "") !== (a.expiresAt ?? "")) {
      out.changed.push(`${a.name}: renewal ${b.expiresAt ? fmtDate(b.expiresAt) : "not set"} → ${a.expiresAt ? fmtDate(a.expiresAt) : "not set"}`);
    }
  }

  const sb = new Map(before.sites.map((s) => [s.id, s]));
  const sa = new Map(after.sites.map((s) => [s.id, s]));
  for (const [id, s] of sa) if (!sb.has(id) && !s.revoked) out.added.push(`website ${s.name}`);
  for (const [id, s] of sb) if ((!sa.has(id) || sa.get(id)!.revoked) && !s.revoked) out.removed.push(`website ${s.name}`);
  for (const [id, b] of sb) {
    const a = sa.get(id);
    if (a && !a.revoked && b.paused !== a.paused) out.changed.push(`website ${a.name}: licence ${b.paused ? "paused" : "active"} → ${a.paused ? "paused" : "active"}`);
  }
  return out;
}

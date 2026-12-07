#!/usr/bin/env node
// Keeps Admin → Backend map honest. Runs before every build (npm
// "prebuild"), so a deploy fails if the map in src/lib/backendMap.json
// no longer matches what the code can be seen to do:
//
//   - an API route exists that the map's "routes" does not list, or the
//     map lists one that is gone,
//   - the code reads a setting (process.env.X) the map's "settings" does
//     not list, or the map lists one the code no longer reads,
//   - the drawing is broken: duplicate ids, arrows to boxes that do not
//     exist, boxes that overlap or fall off the canvas.
//
// It cannot see the live Vercel or Supabase setup; the update prompt on
// the Backend map page covers that. How to fix a failure: edit
// src/lib/backendMap.json (or paste the page's update prompt into an AI
// that has the repo), then run `npm run check:map`.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const map = JSON.parse(fs.readFileSync(path.join(root, "src/lib/backendMap.json"), "utf8"));
const problems = [];

// ---- What the code does ---------------------------------------------
function walk(dir, test, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, test, out);
    else if (test(entry.name, full)) out.push(full);
  }
  return out;
}

const apiRoot = path.join(root, "src/app/api");
const routeFiles = walk(apiRoot, (name) => name === "route.ts" || name === "route.tsx");
const codeRoutes = new Set(routeFiles.map((f) => path.relative(apiRoot, path.dirname(f)).split(path.sep).join("/")));

// Sample code inside the licence prompt mentions settings that belong to
// client apps, not to UnyBase.
const IGNORE_FILES = new Set(["builderPrompt.ts"]);
const IGNORE_SETTINGS = new Set(["NODE_ENV"]);
const sources = walk(path.join(root, "src"), (name) => /\.(ts|tsx)$/.test(name) && !IGNORE_FILES.has(name));
const codeSettings = new Set();
for (const f of sources) {
  const text = fs.readFileSync(f, "utf8");
  for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) codeSettings.add(m[1]);
  for (const m of text.matchAll(/emailsFromEnv\(\s*"([A-Z][A-Z0-9_]*)"\s*\)/g)) codeSettings.add(m[1]);
}
for (const s of IGNORE_SETTINGS) codeSettings.delete(s);

// ---- The map against the code ---------------------------------------
const mapRoutes = new Map();
for (const r of map.routes ?? []) {
  if (mapRoutes.has(r.path)) problems.push(`routes lists "${r.path}" twice.`);
  mapRoutes.set(r.path, r);
  if (!r.who) problems.push(`Route "${r.path}" needs a "who" (who may call it).`);
}
for (const r of [...codeRoutes].sort()) {
  if (!mapRoutes.has(r)) problems.push(`API route /api/${r} is not in the backend map. Add it to "routes" in src/lib/backendMap.json.`);
}
for (const r of mapRoutes.keys()) {
  if (!codeRoutes.has(r)) problems.push(`The backend map lists /api/${r}, which no longer exists. Remove it from "routes".`);
}

const mapSettings = new Map();
for (const s of map.settings ?? []) {
  if (mapSettings.has(s.name)) problems.push(`settings lists "${s.name}" twice.`);
  mapSettings.set(s.name, s);
}
for (const name of [...codeSettings].sort()) {
  if (!mapSettings.has(name)) problems.push(`The code reads the setting ${name}, which is not in the backend map. Add it to "settings".`);
  else if (mapSettings.get(name).readByApp === false) problems.push(`Setting ${name} is marked "readByApp": false but the code reads it.`);
}
for (const [name, s] of mapSettings) {
  if (s.readByApp !== false && !codeSettings.has(name)) {
    problems.push(`The backend map lists the setting ${name}, but nothing in src reads it. Remove it, or mark it "readByApp": false if it is only set on the Vercel project.`);
  }
}

// ---- The drawing ----------------------------------------------------
const SIDES = new Set(["top", "right", "bottom", "left"]);
const KINDS = new Set(["plain", "vercel", "supabase", "outside"]);
const rects = new Map();
const add = (id, r, what) => {
  if (!id || rects.has(id)) problems.push(`${what} id "${id}" is missing or used twice.`);
  for (const k of ["x", "y", "w", "h"]) {
    if (typeof r[k] !== "number" || Number.isNaN(r[k])) problems.push(`${what} "${id}" needs a numeric ${k}.`);
  }
  rects.set(id, r);
};
for (const z of map.zones ?? []) add(z.id, z, "Zone");
for (const n of map.nodes ?? []) {
  add(n.id, n, "Box");
  if (!KINDS.has(n.kind)) problems.push(`Box "${n.id}" has kind "${n.kind}"; use one of ${[...KINDS].join(", ")}.`);
  if (!n.title || !n.text) problems.push(`Box "${n.id}" needs a title and a text.`);
}
for (const e of map.edges ?? []) {
  for (const end of ["from", "to"]) {
    if (!rects.has(e[end])) problems.push(`An arrow ${end === "from" ? "starts at" : "ends at"} "${e[end]}", which is not a box or zone.`);
  }
  if (!SIDES.has(e.fromSide) || !SIDES.has(e.toSide)) problems.push(`Arrow ${e.from} → ${e.to} needs fromSide and toSide (top, right, bottom or left).`);
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (a, z) => a.x >= z.x && a.y >= z.y && a.x + a.w <= z.x + z.w && a.y + a.h <= z.y + z.h;
const nodes = map.nodes ?? [];
const fixed = [
  { id: "key", ...map.key },
  { id: "notes", ...map.notes },
];
for (const n of nodes) {
  if (n.x < 0 || n.y < 0 || n.x + n.w > map.canvas.w || n.y + n.h > map.canvas.h) {
    problems.push(`Box "${n.id}" falls outside the ${map.canvas.w} × ${map.canvas.h} canvas.`);
  }
  for (const z of map.zones ?? []) {
    if (overlaps(n, z) && !inside(n, z)) problems.push(`Box "${n.id}" sticks out of the zone "${z.id}". Move it fully inside or fully outside.`);
  }
  for (const f of fixed) {
    if (overlaps(n, f)) problems.push(`Box "${n.id}" overlaps the ${f.id} panel.`);
  }
}
for (let i = 0; i < nodes.length; i++) {
  for (let j = i + 1; j < nodes.length; j++) {
    if (overlaps(nodes[i], nodes[j])) problems.push(`Boxes "${nodes[i].id}" and "${nodes[j].id}" overlap.`);
  }
}
if (overlaps(fixed[0], fixed[1])) problems.push(`The key and the notes panel overlap.`);
for (const z of map.zones ?? []) {
  if (z.x + z.w > map.canvas.w || z.y + z.h > map.canvas.h) problems.push(`Zone "${z.id}" falls outside the canvas.`);
}

if (!/^\d{4}-\d{2}-\d{2}$/.test(map.meta?.checkedOn ?? "")) problems.push(`meta.checkedOn must be a date (YYYY-MM-DD).`);
if (!/^[0-9a-f]{7,40}$/.test(map.meta?.commit ?? "")) problems.push(`meta.commit must be a git commit hash (7 to 40 hex characters).`);

// Secrets never belong in the map.
const raw = JSON.stringify(map);
if (/(eyJ[A-Za-z0-9_-]{20,}|sk_(live|test)_|re_[A-Za-z0-9]{16,}|unyb_live_[0-9a-f]{8,}|unyl_[0-9a-f]{16,})/.test(raw)) {
  problems.push(`The backend map looks like it contains a key or token. It holds setting NAMES only; remove the value.`);
}

if (problems.length) {
  console.error("\nThe backend map (src/lib/backendMap.json) is out of date:\n");
  for (const p of problems) console.error(`  - ${p}`);
  console.error(
    '\nEdit src/lib/backendMap.json, or paste the update prompt from Admin → Backend map into an AI that has the repo. Then run "npm run check:map".\n'
  );
  process.exit(1);
}
console.log(
  `Backend map check passed: ${nodes.length} boxes, ${(map.edges ?? []).length} arrows, ${mapRoutes.size} API routes, ${mapSettings.size} settings.`
);

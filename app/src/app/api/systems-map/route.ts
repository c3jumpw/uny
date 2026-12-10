import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { serviceClient, hasServiceRole, emailForUser } from "@/lib/supabase/service";
import { accessScope, inScope } from "@/lib/connector/access";
import {
  MAP_BUCKET,
  MAP_FILE_MAX,
  MAP_FILE_TYPES,
  SNAPSHOT_COLUMNS,
  isUuid,
  loadMapData,
  type SnapshotRow,
} from "@/lib/systemsMapData";

// Systems map history.
//
// POST { action, ... }
//   save        { workspace, label? }          snapshot of the map as it is now
//   paste       { workspace, text, label? }    text pasted from elsewhere
//   upload-url  { workspace, fileType, fileSize }
//                 a one-time link to upload a picture or PDF (up to 10 MB)
//                 straight to private storage
//   attach      { workspace, path, fileName, label? }
//                 records that upload in the history
//   file        { id }                          a 5-minute link to open an upload
//   delete      { id }                          workspace owner, super admin,
//                                               or whoever added it
//
// Allowed for the workspace owner, super admins, and technical admins
// holding a live grant from the owner (the same people who can read
// the history under Row Level Security). The map saved is built here
// from the database, never taken from the browser.

const PER_DAY = 50;

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

function cleanLabel(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim().slice(0, 120);
  return t || null;
}

function cleanFileName(v: unknown): string {
  const t = typeof v === "string" ? v.replace(/[\\/\u0000-\u001f]/g, "").trim().slice(0, 200) : "";
  return t || "map";
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return bad("unauthorized", 401);
  if (!hasServiceRole()) return bad("server_error", 503);

  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const action = body.action;
  const db = serviceClient();
  const scope = await accessScope(db, user.id);
  const allowed = (owner: string) => owner === user.id || inScope(scope, owner);

  // ---- Actions on an existing snapshot ----
  if (action === "file" || action === "delete") {
    if (!isUuid(body.id)) return bad("Missing snapshot.");
    const { data } = await db.from("systems_map_snapshots").select(SNAPSHOT_COLUMNS + ", file_path").eq("id", body.id).maybeSingle();
    const row = data as (SnapshotRow & { file_path: string | null }) | null;
    if (!row || !allowed(row.workspace_owner_id)) return bad("not_found_or_forbidden", 404);

    if (action === "file") {
      if (!row.file_path) return bad("That snapshot has no file.");
      const { data: signed, error } = await db.storage.from(MAP_BUCKET).createSignedUrl(row.file_path, 300);
      if (error || !signed?.signedUrl) return bad("Couldn't open the file. Try again.", 500);
      return NextResponse.json({ url: signed.signedUrl });
    }

    const mayDelete = row.workspace_owner_id === user.id || scope.all || row.created_by === user.id;
    if (!mayDelete) return bad("Only the workspace owner, a super admin or whoever added it can delete this.", 403);
    if (row.file_path) await db.storage.from(MAP_BUCKET).remove([row.file_path]);
    const { error } = await db.from("systems_map_snapshots").delete().eq("id", row.id);
    if (error) return bad("Couldn't delete it. Try again.", 500);
    return NextResponse.json({ ok: true });
  }

  // ---- Actions that add to a workspace's history ----
  if (!isUuid(body.workspace)) return bad("Missing workspace.");
  const workspace = body.workspace;
  if (!allowed(workspace)) return bad("not_found_or_forbidden", 404);

  if (action === "upload-url") {
    const type = typeof body.fileType === "string" ? body.fileType : "";
    const ext = MAP_FILE_TYPES[type];
    if (!ext) return bad("Upload a PNG, JPEG or WebP picture, or a PDF.");
    const size = Number(body.fileSize);
    if (!Number.isFinite(size) || size <= 0) return bad("That file looks empty.");
    if (size > MAP_FILE_MAX) return bad("That file is over 10 MB. Export a smaller picture or PDF.");
    const path = `${workspace}/${randomUUID()}.${ext}`;
    const { data, error } = await db.storage.from(MAP_BUCKET).createSignedUploadUrl(path);
    if (error || !data) return bad("Couldn't get an upload link. Try again.", 500);
    return NextResponse.json({ path: data.path, token: data.token });
  }

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await db
    .from("systems_map_snapshots")
    .select("id", { count: "exact", head: true })
    .eq("created_by", user.id)
    .gt("created_at", since);
  if ((count ?? 0) >= PER_DAY) return bad(`That's ${PER_DAY} snapshots today. Try again tomorrow.`, 429);

  const base = {
    workspace_owner_id: workspace,
    label: cleanLabel(body.label),
    created_by: user.id,
    created_by_email: user.email ?? null,
  };

  let insert: Record<string, unknown>;
  if (action === "save") {
    const email = workspace === user.id ? user.email ?? "" : (await emailForUser(workspace)) ?? "";
    const data = await loadMapData(db, { id: workspace, email }, db);
    if (!data.credentials.length && !data.domains.length && !data.sites.length) {
      return bad("There's nothing to save yet: this workspace has no credentials, domains or websites.");
    }
    insert = { ...base, kind: "manual", data };
  } else if (action === "paste") {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return bad("Paste the map's text first.");
    if (text.length > 20000) return bad("That's over 20,000 characters. Paste a shorter version.");
    insert = { ...base, kind: "paste", note: text };
  } else if (action === "attach") {
    const path = typeof body.path === "string" ? body.path : "";
    const m = path.match(/^([0-9a-f-]{36})\/([0-9a-f-]{36})\.(png|jpg|webp|pdf)$/i);
    if (!m || m[1].toLowerCase() !== workspace.toLowerCase()) return bad("That upload doesn't belong to this workspace.");
    const { data: found } = await db.storage.from(MAP_BUCKET).list(workspace, { search: `${m[2]}.${m[3]}`, limit: 1 });
    const obj = found?.find((f) => f.name === `${m[2]}.${m[3]}`);
    const meta = (obj?.metadata ?? {}) as { size?: number; mimetype?: string };
    if (!obj || !meta.mimetype || !MAP_FILE_TYPES[meta.mimetype]) return bad("The upload didn't arrive. Try again.");
    const { count: dup } = await db
      .from("systems_map_snapshots")
      .select("id", { count: "exact", head: true })
      .eq("file_path", path);
    if (dup) return bad("That file is already in the history.");
    insert = {
      ...base,
      kind: "upload",
      file_path: path,
      file_name: cleanFileName(body.fileName),
      file_type: meta.mimetype,
      file_size: meta.size ?? null,
    };
  } else {
    return bad("Unknown action.");
  }

  const { data: row, error } = await db.from("systems_map_snapshots").insert(insert).select(SNAPSHOT_COLUMNS).single();
  if (error || !row) return bad("Couldn't save it. Try again.", 500);
  return NextResponse.json({ snapshot: row as SnapshotRow });
}

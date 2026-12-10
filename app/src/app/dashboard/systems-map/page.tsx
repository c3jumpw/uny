import { createClient } from "@/lib/supabase/server";
import { serviceClient, hasServiceRole, emailForUser } from "@/lib/supabase/service";
import { accessScope, inScope, type Scope } from "@/lib/connector/access";
import { SNAPSHOT_COLUMNS, isUuid, loadMapData, type SnapshotRow } from "@/lib/systemsMapData";
import { SystemsMapClient, type Snapshot, type Workspace } from "@/components/SystemsMapClient";

// Dashboard → Systems map.
//
// For everyone. Draws a workspace's systems, the websites, credentials
// and domains they use, and the accounts behind them, from what's
// already in UnyBase; no keys. Credentials and domains are read as the
// signed-in person (Row Level Security), so someone a vault was shared
// with sees exactly what was shared. Websites and the history are for
// people with full access to the workspace: its owner, super admins and
// technical admins holding a live grant.

export const dynamic = "force-dynamic";
export const metadata = { title: "Systems map — UnyBase" };

export default async function SystemsMapPage({ searchParams }: { searchParams: Promise<{ workspace?: string }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { workspace: wanted } = await searchParams;

  const [{ data: ownerData }, { data: domainOwners }] = await Promise.all([
    supabase.rpc("integration_owner_emails"),
    supabase.from("domains").select("workspace_owner_id"),
  ]);
  const emails = new Map<string, string>([[user.id, user.email ?? "Your workspace"]]);
  for (const o of (ownerData as Array<{ owner_id: string; email: string }> | null) ?? []) {
    if (!emails.has(o.owner_id)) emails.set(o.owner_id, o.email);
  }
  for (const d of (domainOwners as Array<{ workspace_owner_id: string }> | null) ?? []) {
    if (!emails.has(d.workspace_owner_id)) emails.set(d.workspace_owner_id, (await emailForUser(d.workspace_owner_id)) ?? "Another workspace");
  }

  const service = hasServiceRole() ? serviceClient() : null;
  const scope: Scope = service ? await accessScope(service, user.id) : { all: false, owners: new Set([user.id]) };
  const fullFor = (id: string) => id === user.id || inScope(scope, id);

  const workspaces: Workspace[] = Array.from(emails, ([id, email]) => ({ id, email, full: fullFor(id) })).sort((a, b) =>
    a.id === user.id ? -1 : b.id === user.id ? 1 : a.email.localeCompare(b.email)
  );
  const workspaceId = isUuid(wanted) && emails.has(wanted) ? wanted : user.id;
  const full = fullFor(workspaceId);

  const current = await loadMapData(supabase, { id: workspaceId, email: emails.get(workspaceId)! }, full ? service : null);

  let snapshots: Snapshot[] = [];
  if (full) {
    const { data } = await supabase
      .from("systems_map_snapshots")
      .select(SNAPSHOT_COLUMNS)
      .eq("workspace_owner_id", workspaceId)
      .order("created_at", { ascending: false })
      .limit(36);
    snapshots = ((data as SnapshotRow[] | null) ?? []).map((s) => ({
      ...s,
      canDelete: workspaceId === user.id || scope.all || s.created_by === user.id,
    }));
  }

  return (
    <>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ margin: "0 0 6px", fontSize: "1.6rem", fontWeight: 600 }}>Systems map</h1>
        <p style={{ margin: 0, color: "var(--paper-dim)", maxWidth: 760, lineHeight: 1.6 }}>
          How each of your apps connects to the services and accounts behind it, drawn from your vault, domains and websites.
          Give each credential and domain a system in the vault to group them here. Never shows a key.
        </p>
      </div>
      <SystemsMapClient workspaces={workspaces} workspaceId={workspaceId} current={current} snapshots={snapshots} full={full} />
    </>
  );
}

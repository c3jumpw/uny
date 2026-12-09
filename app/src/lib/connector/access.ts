// What a connector session may reach. The connector runs with the
// service role (there is no browser session to carry Row Level
// Security), so this mirrors the RLS rules on integrations exactly:
// your own rows, every row if you are a super admin (user_roles), or a
// client's rows while you hold a live grant from them
// (technical_admin_grants, not revoked, not expired). Vault shares are
// not included: the connector is for admins.
//
// On top of that, the person must still be a super admin or technical
// admin by the SUPER_ADMIN_EMAILS / TECHNICAL_ADMIN_EMAILS settings,
// checked on every request.

import type { SupabaseClient } from "@supabase/supabase-js";
import { canAccessAdmin, getUserRole } from "../admin";
import { lookupsFor, explorerTarget } from "../lookups/catalog";
import { providerLabel, type HealthStatus, type IntegrationType } from "../integrations";
import { INTEGRATION_COLUMNS, type IntegrationRow } from "../lookups/service";

export type Scope = { all: boolean; owners: Set<string> };

export function isConnectorUser(email: string | null | undefined): boolean {
  return canAccessAdmin(getUserRole(email));
}

export async function accessScope(db: SupabaseClient, userId: string): Promise<Scope> {
  const [{ data: roles }, { data: grants }] = await Promise.all([
    db.from("user_roles").select("role").eq("user_id", userId).eq("role", "super_admin").limit(1),
    db.from("technical_admin_grants").select("workspace_owner_id, expires_at").eq("technical_admin_id", userId).is("revoked_at", null),
  ]);
  if ((roles as unknown[] | null)?.length) return { all: true, owners: new Set() };
  const now = Date.now();
  const owners = new Set<string>([userId]);
  for (const g of (grants as Array<{ workspace_owner_id: string; expires_at: string | null }> | null) ?? []) {
    if (!g.expires_at || Date.parse(g.expires_at) > now) owners.add(g.workspace_owner_id);
  }
  return { all: false, owners };
}

export function inScope(scope: Scope, ownerId: string): boolean {
  return scope.all || scope.owners.has(ownerId);
}

export type CredentialSummary = {
  id: string;
  name: string;
  provider: string;
  type: IntegrationType;
  system: string | null;
  client: string;
  account: "agency" | "client";
  health: HealthStatus;
  lookups: Array<{ id: string; label: string }>;
  explorer: string | null;
};

export async function listCredentials(
  db: SupabaseClient,
  userId: string,
  emailFor: (id: string) => Promise<string | null>,
  filter: { client?: string; provider?: string } = {}
): Promise<CredentialSummary[]> {
  const scope = await accessScope(db, userId);
  let q = db
    .from("integrations")
    .select("id, name, workspace_owner_id, integration_type, custom_provider_name, associated_system, account_ownership, health_status, base_url")
    .order("name");
  if (!scope.all) q = q.in("workspace_owner_id", Array.from(scope.owners));
  const { data } = await q;
  const rows = (data as Array<{
    id: string;
    name: string;
    workspace_owner_id: string;
    integration_type: IntegrationType;
    custom_provider_name: string | null;
    associated_system: string | null;
    account_ownership: string;
    health_status: HealthStatus;
    base_url: string | null;
  }> | null) ?? [];

  const emails = new Map<string, string>();
  for (const owner of new Set(rows.map((r) => r.workspace_owner_id))) {
    emails.set(owner, (await emailFor(owner)) ?? "unknown workspace");
  }

  const wantClient = filter.client?.trim().toLowerCase();
  const wantProvider = filter.provider?.trim().toLowerCase();
  return rows
    .filter((r) => inScope(scope, r.workspace_owner_id))
    .map((r) => ({
      id: r.id,
      name: r.name,
      provider: providerLabel(r),
      type: r.integration_type,
      system: r.associated_system,
      client: emails.get(r.workspace_owner_id) ?? "unknown workspace",
      account: (r.account_ownership === "agency_master" ? "agency" : "client") as "agency" | "client",
      health: r.health_status,
      lookups: lookupsFor(r.integration_type).map((l) => ({ id: l.id, label: l.label })),
      explorer: explorerTarget(r.integration_type, r.base_url).origin,
    }))
    .filter((c) => !wantClient || c.client.toLowerCase().includes(wantClient) || (c.system ?? "").toLowerCase().includes(wantClient))
    .filter((c) => !wantProvider || c.provider.toLowerCase().includes(wantProvider) || c.type.includes(wantProvider));
}

export async function loadUsable(db: SupabaseClient, userId: string, id: string): Promise<IntegrationRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [{ data }, scope] = await Promise.all([
    db.from("integrations").select(INTEGRATION_COLUMNS).eq("id", id).maybeSingle(),
    accessScope(db, userId),
  ]);
  const row = data as IntegrationRow | null;
  if (!row || !inScope(scope, row.workspace_owner_id)) return null;
  return row;
}

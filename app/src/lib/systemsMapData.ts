// Server side of the systems map: reading a workspace's credentials,
// domains and licensed websites into the SystemsMapData shape that
// src/lib/systemsMap.ts draws and that snapshots store. Only names,
// providers, systems, account labels, health and dates are read: never
// a credential, a hint of one, or an environment variable.

import type { SupabaseClient } from "@supabase/supabase-js";
import { providerLabel, type HealthStatus, type IntegrationType } from "./integrations";
import type { SysCredential, SysDomain, SysSite, SystemsMapData } from "./systemsMap";
import { accessScope, inScope } from "./connector/access";

export const CRED_COLUMNS =
  "id, workspace_owner_id, name, integration_type, custom_provider_name, associated_system, account_identifier, account_ownership, health_status, expires_at";
export const DOMAIN_COLUMNS =
  "id, workspace_owner_id, domain_name, associated_system, registrar, registrar_account, dns_provider, dns_account, expires_at, ssl_expires_at, account_ownership, registrar_credential_id";
export const SITE_COLUMNS = "id, owner_id, site_name, domain, revoked_at, effective_status";

export type CredRow = {
  id: string;
  workspace_owner_id: string;
  name: string;
  integration_type: IntegrationType;
  custom_provider_name: string | null;
  associated_system: string | null;
  account_identifier: string | null;
  account_ownership: string;
  health_status: HealthStatus;
  expires_at: string | null;
};
export type DomainRowLite = {
  id: string;
  workspace_owner_id: string;
  domain_name: string;
  associated_system: string | null;
  registrar: string | null;
  registrar_account: string | null;
  dns_provider: string | null;
  dns_account: string | null;
  expires_at: string | null;
  ssl_expires_at: string | null;
  account_ownership: string;
  registrar_credential_id: string | null;
};
export type SiteRowLite = {
  id: string;
  owner_id: string | null;
  site_name: string;
  domain: string | null;
  revoked_at: string | null;
  effective_status: string | null;
};

const own = (v: string): "agency" | "client" => (v === "agency_master" ? "agency" : "client");
const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

export function mapDataFromRows(
  workspace: { id: string; email: string },
  creds: CredRow[],
  domains: DomainRowLite[],
  sites: SiteRowLite[],
  generatedAt = new Date().toISOString()
): SystemsMapData {
  const credentials: SysCredential[] = creds
    .filter((c) => c.workspace_owner_id === workspace.id)
    .map((c) => ({
      id: c.id,
      name: c.name,
      provider: providerLabel(c),
      system: clean(c.associated_system),
      ownership: own(c.account_ownership),
      account: clean(c.account_identifier),
      health: c.health_status ?? "unknown",
      expiresAt: c.expires_at,
    }));
  const doms: SysDomain[] = domains
    .filter((d) => d.workspace_owner_id === workspace.id)
    .map((d) => ({
      id: d.id,
      name: d.domain_name,
      system: clean(d.associated_system),
      registrar: clean(d.registrar),
      registrarAccount: clean(d.registrar_account),
      dns: clean(d.dns_provider),
      dnsAccount: clean(d.dns_account),
      expiresAt: d.expires_at,
      sslExpiresAt: d.ssl_expires_at,
      ownership: own(d.account_ownership),
      registrarCredentialId: d.registrar_credential_id,
    }));
  const s: SysSite[] = sites
    .filter((x) => x.owner_id === workspace.id)
    .map((x) => ({
      id: x.id,
      name: x.site_name,
      domain: clean(x.domain),
      paused: x.effective_status === "paused",
      revoked: Boolean(x.revoked_at) || x.effective_status === "retired",
    }));
  return { version: 1, workspace, generatedAt, credentials, domains: doms, sites: s };
}

/**
 * One workspace's map. `db` decides what is visible: the signed-in
 * person's client (Row Level Security) on the page, the service client
 * after an access check everywhere else. Licensed websites are readable
 * only with the service client, so pass `sitesDb` only once the person
 * is known to have full access to the workspace.
 */
export async function loadMapData(
  db: SupabaseClient,
  workspace: { id: string; email: string },
  sitesDb: SupabaseClient | null
): Promise<SystemsMapData> {
  const [{ data: c }, { data: d }, sites] = await Promise.all([
    db.from("integrations").select(CRED_COLUMNS).eq("workspace_owner_id", workspace.id).order("name"),
    db.from("domains").select(DOMAIN_COLUMNS).eq("workspace_owner_id", workspace.id).order("domain_name"),
    sitesDb
      ? sitesDb.from("licensed_sites_admin").select(SITE_COLUMNS).eq("owner_id", workspace.id).order("site_name")
      : Promise.resolve({ data: [] as SiteRowLite[] }),
  ]);
  return mapDataFromRows(
    workspace,
    (c as CredRow[] | null) ?? [],
    (d as DomainRowLite[] | null) ?? [],
    ((sites as { data: unknown }).data as SiteRowLite[] | null) ?? []
  );
}

/**
 * Full access to a workspace's map: its owner, a super admin, or a
 * technical admin holding a live grant from the owner. People a vault
 * was shared with can see the map of what was shared, but not the
 * websites, the history or the save buttons.
 */
export async function hasFullAccess(service: SupabaseClient, userId: string, ownerId: string): Promise<boolean> {
  if (userId === ownerId) return true;
  return inScope(await accessScope(service, userId), ownerId);
}

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

export type SnapshotKind = "manual" | "monthly" | "upload" | "paste";

export type SnapshotRow = {
  id: string;
  workspace_owner_id: string;
  kind: SnapshotKind;
  label: string | null;
  data: SystemsMapData | null;
  note: string | null;
  file_name: string | null;
  file_type: string | null;
  file_size: number | null;
  created_by: string | null;
  created_by_email: string | null;
  period: string | null;
  created_at: string;
};

export const SNAPSHOT_COLUMNS =
  "id, workspace_owner_id, kind, label, data, note, file_name, file_type, file_size, created_by, created_by_email, period, created_at";

export const MAP_FILE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
export const MAP_FILE_MAX = 10 * 1024 * 1024;
export const MAP_BUCKET = "systems-maps";

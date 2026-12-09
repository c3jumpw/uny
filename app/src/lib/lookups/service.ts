// Server-only glue shared by /api/integrations/lookup (people in the
// browser) and /api/mcp (Claude through the UnyBase connector): turn an
// integrations row into a lookup context with its key decrypted in
// memory, and write the use to the card's history.

import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptCredential } from "../crypto";
import { providerLabel, type AuthScheme, type IntegrationType } from "../integrations";
import type { LookupContext } from "./run";

export const INTEGRATION_COLUMNS =
  "id, name, workspace_owner_id, integration_type, custom_provider_name, base_url, auth_scheme, auth_param_name, credential_ciphertext, credential_iv, credential_tag";

export type IntegrationRow = {
  id: string;
  name: string;
  workspace_owner_id: string;
  integration_type: IntegrationType;
  custom_provider_name: string | null;
  base_url: string | null;
  auth_scheme: AuthScheme | null;
  auth_param_name: string | null;
  credential_ciphertext: string | null;
  credential_iv: string | null;
  credential_tag: string | null;
};

export class DecryptError extends Error {
  constructor() {
    super("This credential could not be decrypted. Re-enter it on the card to fix it.");
  }
}

export function contextFor(row: IntegrationRow): LookupContext {
  let credential: string | null = null;
  if (row.credential_ciphertext && row.credential_iv && row.credential_tag) {
    try {
      credential = decryptCredential({ ciphertext: row.credential_ciphertext, iv: row.credential_iv, tag: row.credential_tag });
    } catch {
      throw new DecryptError();
    }
  }
  return {
    type: row.integration_type,
    credential,
    baseUrl: row.base_url,
    authScheme: row.auth_scheme ?? "bearer",
    authParamName: row.auth_param_name,
    providerName: providerLabel(row),
  };
}

export async function logUse(
  db: SupabaseClient,
  integrationId: string,
  actor: { id: string; email: string },
  eventType: string,
  detail: string
): Promise<void> {
  const { error } = await db.from("integration_events").insert({
    integration_id: integrationId,
    actor_user_id: actor.id,
    actor_email: actor.email,
    event_type: eventType,
    detail,
  });
  if (error) console.error("[integration_events] write failed", error);
}

export function explorePathForLog(path: string): string {
  const p = (path ?? "").trim();
  const q = p.indexOf("?");
  return (q >= 0 ? p.slice(0, q) + " (with a query)" : p).slice(0, 200);
}

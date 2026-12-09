// Server-only: one health check entry point for every provider. Most are
// plain HTTP calls in lib/integrations.ts; a PostgreSQL connection string
// needs a database driver, so it is checked here instead.

import { runHealthCheck, type AuthScheme, type HealthStatus, type IntegrationType } from "../integrations";
import { checkPostgres } from "./postgres";

export async function checkIntegration(
  type: IntegrationType,
  credential: string | null,
  baseUrl: string | null,
  auth?: { scheme: AuthScheme; paramName: string | null }
): Promise<{ status: HealthStatus; detail: string }> {
  if (type === "postgres") return checkPostgres(credential);
  return runHealthCheck(type, credential, baseUrl, auth);
}

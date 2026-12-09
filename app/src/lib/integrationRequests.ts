// Integration requests: an admin asks for a lookup or action UnyBase
// doesn't have yet (a new program, a database, something that changes
// data), a super admin decides, and approved requests are built into
// UnyBase with the prompt below. Safe to import in the browser.

export type RequestStatus = "new" | "reviewing" | "approved" | "declined" | "built";
export type RequestAccess = "read" | "write";

export type IntegrationRequest = {
  id: string;
  requested_by: string | null;
  requested_by_email: string;
  integration_id: string | null;
  integration_name: string | null;
  service: string;
  need: string;
  access: RequestAccess;
  docs_url: string | null;
  status: RequestStatus;
  decision_note: string | null;
  decided_by_email: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
};

export const STATUS_LABEL: Record<RequestStatus, string> = {
  new: "New",
  reviewing: "Reviewing",
  approved: "Approved",
  declined: "Declined",
  built: "Built",
};

export const STATUSES: RequestStatus[] = ["new", "reviewing", "approved", "declined", "built"];

export type NewRequest = { service: string; need: string; access: RequestAccess; docsUrl: string | null; integrationId: string | null };

export function validateRequest(raw: Record<string, unknown>): { input?: NewRequest; error?: string } {
  const service = typeof raw.service === "string" ? raw.service.trim() : "";
  const need = typeof raw.need === "string" ? raw.need.trim() : "";
  const access = raw.access === "write" ? "write" : "read";
  const docsRaw = typeof raw.docsUrl === "string" ? raw.docsUrl.trim() : "";
  const integrationId = typeof raw.integrationId === "string" && /^[0-9a-f-]{36}$/i.test(raw.integrationId) ? raw.integrationId : null;
  if (!service) return { error: "Name the service or program." };
  if (service.length > 100) return { error: "Keep the service name under 100 characters." };
  if (need.length < 10) return { error: "Say what you need in a sentence or two." };
  if (need.length > 2000) return { error: "Keep it under 2,000 characters." };
  let docsUrl: string | null = null;
  if (docsRaw) {
    try {
      const u = new URL(docsRaw);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      docsUrl = u.toString().slice(0, 500);
    } catch {
      return { error: "The docs link should be a web address starting with https://." };
    }
  }
  return { input: { service, need, access, docsUrl, integrationId } };
}

// What a super admin pastes into Claude (with the repo) to build an
// approved request the same way the existing lookups were built.
export function buildRequestPrompt(r: Pick<IntegrationRequest, "service" | "need" | "access" | "docs_url" | "integration_name" | "requested_by_email" | "id">): string {
  const write = r.access === "write";
  return `# Build into UnyBase: ${r.service}

Integration request ${r.id} from ${r.requested_by_email}${r.integration_name ? `, sent from the vault card "${r.integration_name}"` : ""}.

What they need:
${r.need}

${write ? "It changes something in the service (a write)." : "It only reads."}${r.docs_url ? `\nDocs: ${r.docs_url}` : ""}

## How to build it

Work in the repo c3jumpw/uny (app in app/). Read CLAUDE.md first and follow it.

1. Check the service's current API docs before writing code (endpoints, auth header, pagination, rate limits). Don't work from memory.
2. If UnyBase has no provider type for this service yet, add one: IntegrationType and PROVIDERS in app/src/lib/integrations.ts, and a health check (a cheap read-only call).
3. ${
    write
      ? "This is a write, so build it as its own action like Send to Vercel (app/src/lib/lookups/vercelEnv.ts, app/src/app/api/integrations/send-to-vercel, app/src/components/SendToVercelPanel.tsx): admins only, RLS on every credential it uses, a confirm step that says exactly what will change, logged on each card, never returning the key. Don't add it to the Claude connector, which only reads."
      : "Add it as a lookup: an entry in LOOKUPS in app/src/lib/lookups/catalog.ts and a runner in app/src/lib/lookups/run.ts. Fixed GET endpoints only, pick only the fields you show (names and IDs), use the request budget and getJson, and add a note for anything a token can't see. It then works in the Look up panel and through the Claude connector automatically."
  }
4. Never return or log the key; answers go through app/src/lib/lookups/redact.ts.
5. Test it with mocked responses (see how the existing lookups were tested), run npx tsc --noEmit, npm run check:map (add any new API route to app/src/lib/backendMap.json) and npm run check:guide.
6. Tour, screenshots and change log per CLAUDE.md, then commit and push.
7. In UnyBase, Admin → Integration requests, mark request ${r.id} as Built so the requester gets an email.
`;
}

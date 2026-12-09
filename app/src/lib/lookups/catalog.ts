// Lookups: read-only questions UnyBase can ask a provider with a key
// that is already in the vault, so nobody has to run API calls in a
// terminal or paste a key into a chat to find a list ID or a project
// ID.
//
// This file is safe to import from the browser: it describes what
// exists and the shape of the answers. The code that decrypts keys and
// calls providers lives in run.ts and is only used by
// /api/integrations/lookup.

import type { IntegrationType } from "../integrations";

export type LookupInfo = {
  id: string;
  label: string;
  description: string;
  needs?: string;
};

export const LOOKUPS: Partial<Record<IntegrationType, LookupInfo[]>> = {
  clickup: [
    {
      id: "clickup.hierarchy",
      label: "Lists and IDs",
      description:
        "Every workspace, space, folder and list this token can see, with their IDs, including lists that sit outside a folder.",
    },
  ],
  github_pat: [
    {
      id: "github.repos",
      label: "Repositories",
      description: "Every repository this token can reach, with its ID, visibility and default branch.",
    },
  ],
  vercel: [
    {
      id: "vercel.projects",
      label: "Teams and projects",
      description:
        "The personal account and each team, with every project's ID, framework and Git repository. Environment variables are never read.",
    },
  ],
  systeme_io: [
    {
      id: "systeme.tags",
      label: "Tags",
      description: "Every tag in the systeme.io account, with its ID.",
    },
  ],
  postgres: [
    {
      id: "postgres.schema",
      label: "Tables and columns",
      description: "Every table and view with its columns and types, over a read-only connection. No rows are read.",
    },
  ],
  supabase: [
    {
      id: "supabase.tables",
      label: "Tables and columns",
      description: "The tables, views and database functions the project's API exposes, with their columns.",
      needs: "Needs a service role or secret key. Supabase no longer gives the table list to anon or publishable keys.",
    },
  ],
};

export function lookupsFor(type: IntegrationType): LookupInfo[] {
  return LOOKUPS[type] ?? [];
}

export function findLookup(id: string): { type: IntegrationType; info: LookupInfo } | null {
  for (const [type, list] of Object.entries(LOOKUPS)) {
    const info = list?.find((l) => l.id === id);
    if (info) return { type: type as IntegrationType, info };
  }
  return null;
}

// ---- Answers ----

export type LookupColumn = { label: string; id?: boolean };

export type LookupTable = {
  lookup: string;
  title: string;
  columns: LookupColumn[];
  rows: string[][];
  notes: string[];
  truncated: boolean;
  hidden: number;
  requests: number;
};

export type ExploreResult = {
  method: "GET";
  url: string;
  status: number;
  contentType: string;
  body: string;
  truncated: boolean;
  hidden: number;
  redirectedTo?: string;
};

// ---- API explorer: where a GET may go ----

const FIXED_ORIGINS: Partial<Record<IntegrationType, { origin: string; example: string }>> = {
  clickup: { origin: "https://api.clickup.com", example: "/api/v2/team" },
  github_pat: { origin: "https://api.github.com", example: "/user/orgs" },
  vercel: { origin: "https://api.vercel.com", example: "/v2/user" },
  systeme_io: { origin: "https://api.systeme.io", example: "/api/contacts?limit=10" },
};

export type ExplorerTarget = { origin: string | null; example: string; problem?: string };

export function explorerTarget(type: IntegrationType, baseUrl: string | null): ExplorerTarget {
  if (type === "postgres") {
    return { origin: null, example: "/", problem: "A database has no web API to explore. Use the Tables and columns lookup above." };
  }
  const fixed = FIXED_ORIGINS[type];
  if (fixed) return { origin: fixed.origin, example: fixed.example };
  const safe = safeOrigin(baseUrl);
  if (!safe.origin) return { origin: null, example: "/", problem: safe.problem };
  let example = "/";
  try {
    const u = new URL(baseUrl as string);
    example = type === "supabase" ? "/rest/v1/" : u.pathname + u.search || "/";
  } catch {
    // keep "/"
  }
  return { origin: safe.origin, example };
}

// The explorer only ever calls the integration's own HTTPS address,
// and never an address inside a private network, so a saved URL can't
// be used to make UnyBase's server reach somewhere it shouldn't.
export function safeOrigin(raw: string | null | undefined): { origin: string | null; problem?: string } {
  if (!raw?.trim()) return { origin: null, problem: "This integration has no URL saved, so there is nowhere to send requests." };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { origin: null, problem: "The saved URL isn't a valid web address." };
  }
  if (u.protocol !== "https:") return { origin: null, problem: "The saved URL must start with https://." };
  if (u.username || u.password) return { origin: null, problem: "The saved URL can't contain a user name or password." };
  const host = u.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return { origin: null, problem: "The saved URL points at a private address." };
  }
  if (host.startsWith("[") || host.includes(":")) {
    return { origin: null, problem: "The explorer doesn't call bare IPv6 addresses." };
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const priv =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224;
    if (priv) return { origin: null, problem: "The saved URL points at a private address." };
  }
  return { origin: u.origin };
}

// Requests the explorer refuses even though they are GETs, because the
// answer would be a secret rather than a name or an ID.
export function blockedReason(type: IntegrationType, url: URL): string | null {
  for (const name of url.searchParams.keys()) {
    if (/decrypt|reveal|secret/i.test(name)) {
      return "Requests that ask a service to decrypt or reveal values aren't allowed here.";
    }
  }
  if (type === "vercel" && /\/env(\/|$)/i.test(url.pathname)) {
    return "Vercel environment variable endpoints are blocked: they can return secret values.";
  }
  if (type === "github_pat" && /\/(secrets|keys)(\/|$)/i.test(url.pathname) && /\/actions\/|\/dependabot\/|\/codespaces\//i.test(url.pathname)) {
    return "GitHub secret endpoints are blocked.";
  }
  return null;
}

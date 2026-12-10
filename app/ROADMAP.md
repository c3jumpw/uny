# UnyBase app roadmap

Living document. Update as phases ship. Kept in-repo so future rebuilds
or context compactions do not lose the spec.

## Phase 1 — Login restored & role system in place ✅

Rebuild the app after the previous CLI-deployed project (`unybase-app`)
got stuck in an unrecoverable state that neither the API nor the
dashboard would roll back.

- Fresh git-linked Vercel project `unybase-app-v2` (rootDirectory=`app`,
  linked to `c3jumpw/uny`, production branch `main`).
- Next.js 16 + React 19 + Supabase SSR auth.
- Routes: `/`, `/login`, `/signup`, `/start`, `/dashboard`,
  `/dashboard/{domains,team,vault}`, `/onboarding/{developer,manual}`,
  `/invite/[token]`, `/admin`, `/auth/callback`,
  `/api/webhooks/systeme`.
- Middleware protects private routes and preserves the `next=` query
  param on redirect.
- Domain `unybase.unywebs.com` moved off the old project onto this one.
- Three-tier role system (see below).
- Onboarding pages now render with the shared logo header.
- Premium plan positioned for AI-powered / integrated workspaces:
  greater processing speeds, larger memory limits.

## Role system

Three tiers, matched by email against env vars in phase 1:

- **super_admin** — UnyBase company platform account. Full control and
  visibility across every workspace, every subscription, every
  integration. Configured via `SUPER_ADMIN_EMAILS`.
- **technical_admin** — Agency-style client-services account. Can
  access and manage multiple client workspaces **when granted access
  by the client**. Configured via `TECHNICAL_ADMIN_EMAILS`. The
  admin shell renders for them, but the data view is scoped to
  workspaces they've been granted access to (empty until phase 2
  wires the grants table).
- **client** — Default role. Regular consumer front-end account. Can
  only see and manage their own workspace.

The API surface (`getUserRole`, `canAccessAdmin`, `roleLabel` in
`app/src/lib/admin.ts`) is stable. When we outgrow env vars we swap
the implementation to read from a `user_roles` table without
touching callers.

## Phase 2 — Subscription admin dashboard ✅

### What shipped
- `subscription_events` table: raw log of every webhook event, matched or not.
- `subscription_status` table: per-user state (active/lapsed/cancelled/never_paid,
  automations_active, cut_off_at/by/reason).
- `api_keys` table: stub `unyb_live_<hex>` per user, auto-issued on signup via
  trigger, `revoked_at` set by cutoff toggle.
- `admin_actions` table: full audit trail of every cutoff/restore.
- `technical_admin_grants` table: workspace-owner grants tech admin access.
- `user_roles` table (public schema): super_admin / technical_admin / client.
  **Do not use `auth.users.is_super_admin`** — GoTrue uses that column for
  Postgres superuser privileges; setting it to `true` breaks login with
  "database error querying schema".
- Webhook `/api/webhooks/systeme`: validates token, logs all events, updates
  status on payment.succeeded / payment.failed / subscription.cancelled.
  Systeme.io does not support manual test API calls — real payment events from
  subscribers will populate the log automatically.
- Admin dashboard `/admin`: real user table, worst-first sort, six-tier status
  matrix (grace/warning/escalated/cutoff-recommended/cut-off/active), cutoff
  toggle with type-CUTOFF confirmation modal, audit trail table.
- Client dashboard `/dashboard`: live subscription status pill + API key card.
- Three-tier RLS: super_admin (via user_roles) sees everything; technical_admin
  sees only workspaces granted to them; client sees only own rows.

### Known gotcha: SQL-inserted users
When seeding accounts directly into `auth.users` via SQL (not the signup flow),
all `text` / `character varying` token columns must be `''` (empty string),
not `NULL`. GoTrue's Go scanner panics on NULL→string conversion and returns
"error finding user: sql: Scan error on column index N, name
\"confirmation_token\": converting NULL to string is unsupported".
Fix: `UPDATE auth.users SET confirmation_token='', recovery_token='', ...`
for any SQL-inserted row.

### What still needs to happen before phase 2 is production-ready
- SMTP config (Supabase → Auth → SMTP) so cutoff/restore emails send to
  clients. Currently stubbed to console.log.
- Admin alert email on payment.failed (currently just updates DB; no outbound).
- Client-side grant UI (phase 4+) so clients can grant/revoke tech admin access
  from workspace settings instead of needing SQL.

## Phase 2 (original spec — kept for reference)

Route: `/admin`, gated by `canAccessAdmin(role)`. Scaffolded in phase
1; wire up in phase 2.

Design principle (user's own words): **automate detection and audit
trail, human owns the kill switch.** Nobody gets locked out by a
glitch.

### Table columns

- User (name / email)
- Subscription status
- Last payment date
- Connected tools (per user)
- Automations (manual pause toggle)

### Data flow

1. Systeme.io webhook → `/api/webhooks/systeme` (endpoint exists in
   phase 1, currently logs payloads only).
2. Parse subscription events (payment success, payment failure,
   subscription cancelled, subscription renewed, refund).
3. Persist to Supabase in a `subscription_events` table (schema TBD).
4. Join events per user for the admin table.
5. **Filter by role:** super_admin sees everything; technical_admin
   sees only workspaces whose owners have granted them access
   (`technical_admin_grants` table).

### Automation cutoff

- **Always manual.** The dashboard flags who to review; the human
  clicks the toggle.
- Notifications on lapse (email) are automated so admin knows *when*
  to look, not what to do.
- Persist an activity log per user for audit trail.

### Client-side grant UI (workspace settings)

Clients grant/revoke technical admin access from their own workspace
settings page: "Grant access to a technical admin" — email lookup,
optional expiration, revoke at will. Grants are what turn the empty
technical-admin view into a real one.

### Open questions to answer before building

1. What does "cut off automations" concretely mean on the user's side?
   Options: revoke API keys, set is_active=false flag, or something
   specific to how UnyBase provisions infrastructure.
2. Which systeme.io webhook events was the old system subscribed to?

## Phase 3 — Integration health & credentials hub ✅

### What shipped
- `integrations` table: per-workspace credential store. Encrypted with
  AES-256-GCM **in the app layer** (`src/lib/crypto.ts`, key in
  `CREDENTIAL_ENCRYPTION_KEY`) before it reaches Postgres, so a DB dump
  or a leaked service-role key is not enough to read credentials.
- `integration_events` table: change history. Records that a credential
  rotated, never the value.
- Live health checks for GitHub, Supabase, systeme.io, ClickUp, Vercel
  and a generic HTTP mode. 401/403 → `failed`; other non-2xx →
  `degraded`; 10s timeout; `Promise.allSettled` so one bad provider
  cannot break the batch.
- Expiry tracking as the secondary signal, escalating at 14d / 7d / 1d
  / past-due. `integrationPriority()` combines health + expiry so the
  vault sorts worst-first.
- Account-ownership field (`agency_master` vs `client_own`) plus the
  provider-side login, for billing and offboarding.
- UI at `/dashboard/vault` with check-all, per-row check, add/edit/delete.
- RLS mirrors phase 2: owner / super admin / granted technical admin.

### Still open in this area
- Health checks are on-demand only (button). No scheduler yet, so the
  expiry emails below are the thing that would catch a rot-in-the-night.
- Expiry reminder emails (14/7/1 days) need SMTP + a cron. Vercel Cron
  is the obvious home for the sweep.
- `CREDENTIAL_ENCRYPTION_KEY` has no rotation procedure yet. Rotating it
  today would orphan every stored ciphertext (the app reports this as a
  distinct actionable error rather than crashing). A re-encrypt script
  is needed before any key rotation.

## Phase 3 — original spec (kept for reference)

Route TBD (candidates: `/dashboard/vault` — already scaffolded — or
`/dashboard/integrations`). One place per workspace for every
integration a client's web app depends on.

### What it stores (per integration)

- Integration name and type (GitHub PAT, Supabase key + URL,
  systeme.io API, ClickUp API + callback URLs, generic env vars).
- Credential value (encrypted at rest).
- Callback URLs where the integration expects them.
- Environmental variable name it maps to on the client's side.
- Metadata: expiration date, last regenerated date, current status
  (active / expiring soon / expired / revoked).
- **Account ownership fields:** the specific login/username tied to
  the integration (Vercel account, GitHub account, Supabase account),
  and whether it lives under **agency's master account** or the
  **client's own account** — matters for billing and offboarding.

### Live health checks

Since the credentials are stored, the hub actively hits each API to
confirm it responds:

- GitHub: check PAT scopes and validity via `GET /user`.
- Supabase: check anon key against `/auth/v1/settings`.
- systeme.io: hit their auth-required endpoint.
- ClickUp: hit `/api/v2/user`.
- Generic HTTP integrations: configurable ping URL + expected status.

Results feed a "green / yellow / red" status per integration.

### Metadata tracking

Layered on top of live checks as a secondary signal:

- Expiration date reminders (email 14 / 7 / 1 days before).
- "Recently regenerated" flag on any token rotation.
- Change history per integration (who, when, from what to what — with
  values redacted).

### Add-new flow

A form for adding a new integration when a client onboards a new
service: paste credential, define callback URL, tag the owning
account, save. The hub tests it immediately and stores the initial
green status.

### Why this earns its place

From the user's own words: "credential rot and silent integration
failures are what usually blow up client web apps quietly." This
turns a reactive triage problem into a proactive dashboard-driven
one, and at agency scale (managing dozens or hundreds of client
apps) it is the difference between operational sanity and chaos.

## Phase 4 — Notifications, grants, onboarding, imports ✅

Shipped: email system (Resend, 11 branded templates, every send logged
to `public.notifications` with a dedupe key for audit + idempotency);
cutoff/restore/payment-failed emails wired; client-facing grants UI at
`/dashboard/settings` with optional expiry; real onboarding content
replacing both "coming back soon" stubs; signup-completion tracking with
day 1/3/7 nudges; bulk subscriber import at `/admin`; vault empty states;
nightly sweep at `/api/cron/sweep` (health re-checks, expiry warnings at
14/7/1 days, failure alerts on transition, signup nudges);
`scripts/rotate-encryption-key.mjs` for credential key rotation.

### Operator setup still required
1. **Resend**: create an account, verify `unywebs.com` as a sending
   domain (DNS records), create an API key, add it to Vercel as
   `RESEND_API_KEY`. Until then every send records as
   `skipped_no_provider` — nothing breaks, nothing sends.
2. **Supabase auth emails** (signup confirmation, password reset) are
   separate from the app's own emails and still come from Supabase.
   Point them at Resend's SMTP under Supabase → Project Settings →
   Auth → SMTP, then restyle under Authentication → Email Templates.
3. `vercel.json` schedules the sweep at 07:00 UTC daily. Vercel Hobby
   allows one cron per project; confirm the plan supports it.

## Phase 11 — Client app licensing (the kill switch) ✅

Every client app Unywebs builds checks in with UnyBase about once a
minute, so a non-paying client's app can be paused from the admin
console instead of by logging into their tool.

- `licensed_sites` table: one row per client app, SHA-256 of its key
  (`unyl_` + 48 hex, shown once), optional link to the owner's UnyBase
  account, switch mode (`auto` / `paused` / `active` = Always on), last
  check-in time and origin. RLS: super admins only.
- `licensed_site_state()` decides the state in one place: retired >
  site Paused > Always on > no owner > owner cut off > owner exempt >
  failed payment (grace) > active. Used by the endpoint and the admin
  view `licensed_sites_admin`, so they cannot disagree.
- `GET /api/license/status` (public, CORS open, `Authorization: Bearer
  unyl_…`) → `{status: active|grace|paused, message, owner_message,
  recheck_after}`. Unknown/retired key → 401; client apps fail open on
  anything but a 200 "paused".
- `/license.js`: drop-in script tag for static and browser-only sites
  (neutral overlay when paused, caches the last answer, fails open).
- `/admin/sites` (super admin): register a site, copy key and builder
  prompt, switch Auto / Paused / Always on (type PAUSE to confirm),
  new key, retire. Every action goes to `admin_actions`; the owner is
  emailed (`site_paused` / `site_restored`) when the site actually
  changes between paused and running. The account cutoff dialog says
  how many linked sites it will pause.
- Builder prompt (`src/lib/builderPrompt.ts`): the spec pasted into
  Claude when building or rebuilding a client app, with a Next.js
  reference implementation that was tested against every state.
- Nothing auto-pauses: a failed payment only yields `grace`, which
  client apps show to the client's own staff, never to the public.

## Phase 12 — Getting-started tour for every role ✅

- `/dashboard/tour` (menu: Help): a step-by-step tour with real
  screenshots and numbered callouts, in four tracks: Getting started
  (everyone), Shared access (collaborators), Technical admin and Super
  admin. Admin tracks show only to those roles. Arrow keys, shareable
  `?track=&step=` links, and "New" badges for steps added since the
  viewer's last visit. The Overview card and welcome banner point to it.
- One source for screenshot text: `src/lib/shotNotes.json` feeds both
  the tour and `/guide`; `src/lib/tour.json` holds the steps.
- Demo workspace (`/guide/demo`, GUIDE_CAPTURE=1 only) now also renders
  Subscriptions (super and technical admin), Client sites and a shared
  vault, from the real components (`AdminSubscriptionsView` was split
  out of `/admin` for this).
- Kept current automatically: `npm run build` runs
  `scripts/check-guide.mjs` and fails if a page lacks a tour step or a
  screenshot and its notes disagree; `.github/workflows/
  guide-screenshots.yml` re-takes every screenshot on each push with a
  frozen clock (`scripts/fake-now.cjs`), so it only commits real visual
  changes. Instructions for future changes are in `/CLAUDE.md`.
- Fixes found while capturing: the dashboard header was unreadable in
  light mode and overflowed on phones; the account cutoff dialog
  inherited right-aligned text.

## Phase 13 — Change log and What's new ✅

- `src/lib/changelog.json`: the record of every change since launch
  (backfilled from the git history), append-only, each entry with its
  type, area, audiences and commits. `src/lib/changelog.ts` filters it
  by role.
- Admin → Change log (`/admin/changelog`): a month-by-month timeline
  with search, type and audience filters, newest/oldest order, and
  CSV/JSON export. Super admins also see internal notes; technical
  admins see what affects them. Technical admins now get admin tabs.
- What's new: the first time someone opens UnyBase after changes that
  apply to their role, a popup walks through them (up to 6, newest
  first, with screenshots or art). Closing it stores the latest change
  id in their `user_metadata.changelog_seen` (via
  `/api/changelog/seen`), so it shows once across devices. New
  accounts start caught up. `/dashboard/whats-new` lists everything
  that applies to them.
- `scripts/check-guide.mjs` now validates the log (order, fields,
  audiences) and fails the build if a tour step has no entry. The rule
  for future changes is in `/CLAUDE.md`.

## Phase 14 — Backend map ✅

- Admin → Backend map (`/admin/backend-map`), for super admins and
  technical admins: one picture of how the Vercel app, the Supabase
  project, systeme.io, Resend and the customers' own services connect,
  with every API route and every setting listed below it. Names only;
  no keys or customer data.
- `src/lib/backendMap.json` is the single source. `backendMapRender.ts`
  turns it into the on-page diagram, the exported `.html` file and the
  print/PDF version, so all three always match. Export PDF opens the
  print window ("Save as PDF"), so there is no PDF library to maintain.
- The page carries a copy-paste prompt (`backendMapPrompt.ts`) that has
  an AI re-check the code and the live Vercel/Supabase setup and edit
  the JSON.
- `scripts/check-backend-map.mjs` runs before every build: it fails if an
  API route or a `process.env` setting is missing from the map (or no
  longer exists), or if boxes overlap, point nowhere, or look like a
  secret. `npm run check:map` runs it alone.

## Phase 15 — Vault lookups ✅

- Vault → Look up on each card, for super admins and technical admins
  (env-var role, plus RLS: a technical admin needs a live grant). Runs
  read-only lookups with the stored key on the server; the key never
  reaches the browser. `POST /api/integrations/lookup`.
- Lookups (`src/lib/lookups/run.ts`): ClickUp workspace → space →
  folder → list with IDs (including folderless lists), GitHub repos,
  Vercel teams and projects (only names and IDs are picked; env values
  dropped), systeme.io tags, Supabase tables and columns (service role
  or secret key). Request budget (85 requests, 45 s) and one retry on
  429 so ClickUp's rate limit and the 60 s function limit hold.
- API explorer: one GET to the provider's fixed origin (or the saved
  https URL for custom/generic, never a private address), no redirects
  followed, Vercel env and GitHub secret endpoints and `decrypt`-style
  queries refused, answers over 1 MB of JSON withheld.
- `src/lib/lookups/redact.ts` hides the key itself, secret-named
  fields, env-shaped values and known token formats in every answer,
  and again in Copy for chat and CSV.
- Every run is logged in `integration_events` (`lookup_run`,
  `api_explored`), so clients see it in the card's history.
- Next (step 3, needs sign-off): expose the same lookups to Claude as a
  UnyBase connector, so builds can ask UnyBase directly.

## Phase 16 — Claude connector and Send to Vercel ✅

- UnyBase is a remote MCP server for Claude at `/api/mcp` (Streamable
  HTTP, stateless; serves MCP 2026-07-28 with `server/discover` and the
  2025 `initialize` handshake). Tools, all read-only: `list_credentials`,
  `run_lookup`, `explore_api`, `get_backend_map`
  (`src/lib/connector/mcp.ts`, `tools.ts`).
- UnyBase is its own OAuth 2.1 server for it: RFC 9728 / RFC 8414
  metadata under `/.well-known`, Claude's Client ID Metadata Document
  (claude.ai / claude.com only) or Dynamic Client Registration (Claude
  callback URLs only), approve screen `/connect/claude` (super and
  technical admins), PKCE S256 codes, 1-hour access tokens, rotating
  30-day refresh tokens with reuse detection, RFC 7009 revocation.
  Tokens are stored as SHA-256 hashes in `connector_*` tables (RLS on,
  service role only).
- Access mirrors RLS (own rows, super admin via `user_roles`, live
  `technical_admin_grants`) plus the env-var role on every request
  (`src/lib/connector/access.ts`). Uses are logged "via Claude".
- Admin → Claude connector (`/admin/connector`): address, setup
  steps, tools, connections with Disconnect.
- Vault → Send to Vercel: writes a stored credential to a Vercel
  project's env var (`POST /v10/projects/{id}/env?upsert=true`, Secret =
  `sensitive`) with a stored Vercel token, after a confirm step; logged
  on both cards; no redeploy (`src/lib/lookups/vercelEnv.ts`).

## Phase 17 — Integration requests and the database lookup ✅

- Admin → Integration requests (`/admin/requests`) and a Request a
  lookup form in the vault's Look up panel. Super and technical admins
  ask; super admins mark reviewing, approve, decline (with a note) or
  built. Emails (Resend, logged in notifications): received → requester,
  new request → every SUPER_ADMIN_EMAILS address, each decision →
  requester. `integration_requests` table (RLS on, service role only;
  migration phase 17, applied). Approved requests carry a build prompt
  (`src/lib/integrationRequests.ts`) for Claude.
- New vault provider `postgres` (connection string). `postgres.schema`
  lookup and the health check (`src/lib/lookups/postgres.ts`, `pg`
  driver): DNS-checked public host only, connect timeout, READ ONLY
  transaction with statement timeout, fixed information_schema query,
  never row data. Health checks go through `lib/lookups/health.ts`
  (route and nightly sweep). Available through the Claude connector.

## Phase 18 — Systems map ✅

- Dashboard → Systems map (`/dashboard/systems-map`), for everyone.
  Draws each workspace's systems, the websites, credentials and domains
  they use, and the accounts behind them, from the vault, domains and
  licensed sites (`src/lib/systemsMap.ts`: layout, HTML/SVG drawing,
  standalone HTML/PDF export, prompt for another AI, text summary,
  comparison; `src/lib/systemsMapData.ts`: loading). Names, providers,
  account labels, health and dates only, never keys.
- Credentials and domains are read as the signed-in person (RLS), so
  vault-share people see what was shared. Websites and history need
  full access: owner, super admin (user_roles) or a live technical
  admin grant.
- History in `systems_map_snapshots` (RLS: owner, super admin, granted
  tech admin read; writes through `/api/systems-map` with the service
  role) and the private bucket `systems-maps` (PNG/JPEG/WebP/PDF, 10 MB,
  signed upload and 5-minute signed download links). Kinds: manual,
  monthly (nightly sweep, one per workspace per month, unique index),
  upload, paste. Compare any map snapshot with now. Migration phase 18,
  applied.
- Claude connector tool `get_systems_map` {client?}: the map as text
  plus changes since the last snapshot, same access as the vault.

## Phase 5+ (backlog)

- Rebuild `/dashboard/domains` with real domain-management UX.
- Rebuild `/dashboard/team` with invites (uses `/invite/[token]`).
- Rebuild `/dashboard/vault` (or fold into phase 3).
- Rebuild `/onboarding/{developer,manual}` flows with real content.
- Prospect-tag flow post-signup.
- Custom Supabase auth email templates (branded sender via SMTP:
  Postmark, Resend, or SendGrid). Configured in Supabase dashboard
  under Authentication → Email Templates and Project Settings → Auth.

## Reference — infra of this app

- Repo: `c3jumpw/uny`, folder `app/`, branch `main`.
- Vercel project: `unybase-app-v2` (id
  `prj_vUCH1sIVFJEtbwC3NfAa7FsRbtps`), team `team_EhbsLA85gVYFcKhJth5adAyd`.
- Supabase project: `uwomibcrrrahucqtsvte`.
- Domain: `unybase.unywebs.com`.
- Env vars on Vercel:
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `SUPER_ADMIN_EMAILS` (comma-separated)
  - `TECHNICAL_ADMIN_EMAILS` (comma-separated)
- Old broken project: `unybase-app` (`prj_QjgR38764hUnXYAIlxDIAXDCXoLX`)
  — safe to delete from the Vercel dashboard once the new setup is
  fully validated.

## Test accounts (per user spec)

- **Super Admin** — `admin@unywebs.com` (UnyBase company platform
  account, full control).
- **Technical Admin** — `c3.jumpw@gmail.com` (client-services account,
  granted access to multiple clients).
- **Client** — any regular signup (managed via `/dashboard`).

Accounts are created via the app's signup flow at `/start`. Role
assignment is automatic based on env var match at sign-in time.

-- Phase 16: UnyBase connector for Claude.
--
-- Claude connects to /api/mcp with OAuth. UnyBase is its own small
-- authorization server: these tables hold the clients Claude registers
-- (or identifies itself as), short-lived authorization codes, and one
-- row per connected Claude session. Tokens are stored only as SHA-256
-- hashes, so a database read can't be turned into a working token.
--
-- Row Level Security is on with no policies: only server code using the
-- service role reads or writes these tables.

create table if not exists public.connector_clients (
  client_id text primary key,
  client_name text,
  redirect_uris text[] not null,
  kind text not null default 'dcr' check (kind in ('dcr', 'cimd')),
  created_at timestamptz not null default now()
);

create table if not exists public.connector_codes (
  code_hash text primary key,
  client_id text not null references public.connector_clients(client_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scope text,
  resource text,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.connector_sessions (
  id uuid primary key default gen_random_uuid(),
  client_id text not null references public.connector_clients(client_id) on delete cascade,
  client_name text,
  user_id uuid not null references auth.users(id) on delete cascade,
  user_email text not null,
  scope text,
  access_hash text not null unique,
  access_expires_at timestamptz not null,
  refresh_hash text not null unique,
  prev_refresh_hash text,
  refresh_expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by text,
  revoked_reason text
);

create index if not exists connector_sessions_user_idx on public.connector_sessions (user_id);
create index if not exists connector_sessions_prev_refresh_idx on public.connector_sessions (prev_refresh_hash);
create index if not exists connector_codes_expires_idx on public.connector_codes (expires_at);

alter table public.connector_clients enable row level security;
alter table public.connector_codes enable row level security;
alter table public.connector_sessions enable row level security;

revoke all on public.connector_clients, public.connector_codes, public.connector_sessions from anon, authenticated;

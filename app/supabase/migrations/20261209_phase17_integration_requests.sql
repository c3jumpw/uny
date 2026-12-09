-- Phase 17: integration requests.
--
-- When a lookup or action UnyBase doesn't have yet is needed (a new
-- program, a database, a write such as Send to Vercel), an admin
-- requests it from the Look up panel or Admin → Integration requests.
-- Super admins review it and decide; approved requests are built into
-- UnyBase. Emails go to the requester and the super admins.
--
-- Row Level Security is on with no policies: the API routes use the
-- service role after checking who is asking.

create table if not exists public.integration_requests (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid references auth.users(id) on delete set null,
  requested_by_email text not null,
  integration_id uuid references public.integrations(id) on delete set null,
  integration_name text,
  service text not null check (char_length(service) between 1 and 100),
  need text not null check (char_length(need) between 1 and 2000),
  access text not null default 'read' check (access in ('read', 'write')),
  docs_url text check (docs_url is null or char_length(docs_url) <= 500),
  status text not null default 'new' check (status in ('new', 'reviewing', 'approved', 'declined', 'built')),
  decision_note text check (decision_note is null or char_length(decision_note) <= 1000),
  decided_by_email text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists integration_requests_status_idx on public.integration_requests (status, created_at desc);
create index if not exists integration_requests_requester_idx on public.integration_requests (requested_by);

alter table public.integration_requests enable row level security;
revoke all on public.integration_requests from anon, authenticated;

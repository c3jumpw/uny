-- Phase 18: systems map history.
--
-- Dashboard → Systems map draws each workspace's apps, the credentials,
-- domains and websites they use, and the accounts behind them, from
-- what's already in UnyBase. This table keeps its history:
--
--   manual  - someone pressed "Save snapshot" (data = the map then)
--   monthly - the nightly sweep's automatic snapshot, one per
--             workspace per calendar month (period = 'YYYY-MM')
--   upload  - a picture or PDF of a map made elsewhere (file in the
--             private systems-maps bucket)
--   paste   - text pasted from elsewhere, e.g. another AI's description
--
-- Snapshots hold names, providers, systems, account labels, health and
-- dates. Never a credential.
--
-- Reading follows the same people as the vault, minus vault shares:
-- the workspace owner, super admins, and technical admins holding a
-- live grant from the owner. Writes go through the API with the service
-- role after the same check.

create table if not exists public.systems_map_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_owner_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('manual', 'monthly', 'upload', 'paste')),
  label text check (label is null or char_length(label) <= 120),
  data jsonb,
  note text check (note is null or char_length(note) <= 20000),
  file_path text check (file_path is null or char_length(file_path) <= 200),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  file_type text check (file_type is null or file_type in ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
  file_size integer check (file_size is null or file_size between 1 and 10485760),
  period text check (period is null or period ~ '^[0-9]{4}-[0-9]{2}$'),
  created_by uuid references auth.users(id) on delete set null,
  created_by_email text,
  created_at timestamptz not null default now(),
  constraint systems_map_snapshots_has_content check (
    (kind in ('manual', 'monthly') and data is not null)
    or (kind = 'paste' and note is not null)
    or (kind = 'upload' and file_path is not null)
  )
);

create unique index if not exists systems_map_snapshots_monthly_idx
  on public.systems_map_snapshots (workspace_owner_id, period)
  where kind = 'monthly';
create index if not exists systems_map_snapshots_workspace_idx
  on public.systems_map_snapshots (workspace_owner_id, created_at desc);

alter table public.systems_map_snapshots enable row level security;
revoke all on public.systems_map_snapshots from anon, authenticated;
grant select on public.systems_map_snapshots to authenticated;

drop policy if exists "systems map snapshots: owner and admins read" on public.systems_map_snapshots;
create policy "systems map snapshots: owner and admins read"
  on public.systems_map_snapshots
  for select to authenticated
  using (
    workspace_owner_id = auth.uid()
    or public.is_super_admin()
    or public.has_tech_admin_grant(workspace_owner_id)
  );

-- Private bucket for uploaded maps. No storage policies: files go in
-- through a one-time signed upload link and come out through a
-- short-lived signed link, both issued by the API after the access
-- check above.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'systems-maps',
  'systems-maps',
  false,
  10485760,
  array['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

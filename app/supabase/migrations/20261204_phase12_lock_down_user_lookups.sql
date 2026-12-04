-- Phase 12: lock down the functions that read auth.users.
--
-- These SECURITY DEFINER helpers were callable with the public anon key,
-- so anyone could check whether an email has an account
-- (find_user_id_by_email), turn an account id into its email
-- (email_for_user), or list the email of every customer with a stored
-- credential (integration_owner_emails). The app now calls the first
-- three from the server only, with the service role.

-- Server-only (service role).
revoke execute on function public.email_for_user(uuid) from public, anon, authenticated;
revoke execute on function public.find_user_id_by_email(text) from public, anon, authenticated;
revoke execute on function public.user_created_at(uuid) from public, anon, authenticated;
grant execute on function public.email_for_user(uuid) to service_role;
grant execute on function public.find_user_id_by_email(text) to service_role;
grant execute on function public.user_created_at(uuid) to service_role;

-- Signed-in people only; each answers for the caller alone.
revoke execute on function public.find_technical_admin_by_email(text) from public, anon;
revoke execute on function public.list_my_grants() from public, anon;
revoke execute on function public.list_my_vault_shares() from public, anon;
revoke execute on function public.list_visible_users_for_admin() from public, anon;
revoke execute on function public.integration_owner_emails() from public, anon;

-- Owner emails only for credentials the caller can already see (the
-- same rules as the integrations read policies), not every customer.
create or replace function public.integration_owner_emails()
returns table(owner_id uuid, email text)
language sql
stable
security definer
set search_path to 'public', 'auth'
as $$
  select distinct i.workspace_owner_id, u.email::text
  from public.integrations i
  join auth.users u on u.id = i.workspace_owner_id
  where auth.uid() is not null
    and (
      i.workspace_owner_id = auth.uid()
      or public.is_super_admin()
      or public.has_tech_admin_grant(i.workspace_owner_id)
      or public.has_vault_share(i.workspace_owner_id, i.associated_system, i.id)
    );
$$;
revoke execute on function public.integration_owner_emails() from public, anon;
grant execute on function public.integration_owner_emails() to authenticated, service_role;

-- Advisor: fixed search_path on the updated_at trigger.
alter function public.touch_updated_at() set search_path = public;

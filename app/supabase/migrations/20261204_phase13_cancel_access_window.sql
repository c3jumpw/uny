-- Phase 13: keep access for a while after a customer cancels.
--
-- systeme.io's "Sale canceled" used to lock the customer out at once.
-- Now the account is marked cancelled with an access_until date
-- (cancelled_at + 14 days, set by the app) and the dashboard stays open
-- until then. A new payment clears both.
alter table public.subscription_status
  add column if not exists cancelled_at timestamptz,
  add column if not exists access_until timestamptz;

comment on column public.subscription_status.cancelled_at is
  'When the subscription was cancelled (systeme.io "Sale canceled"). Cleared by a new payment.';
comment on column public.subscription_status.access_until is
  'A cancelled account keeps the dashboard until this moment. Cleared by a new payment.';

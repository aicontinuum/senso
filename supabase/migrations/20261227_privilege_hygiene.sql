-- Privilege hygiene before the next customer onboarding (2026-12-27).
-- Nothing here changes what a customer can see or do; it removes grants
-- that were never used and that the Supabase security advisor flagged.
-- Applied live via the Supabase MCP the same day.

-- 1. Trigger functions are fired by the database, never called over the
--    API, so no API role needs EXECUTE on them. (Postgres does not check
--    EXECUTE when a trigger fires; verified as a customer login before
--    applying: a threshold update still ran its history trigger.)
revoke execute on function
  public.maintain_alert_threshold_history(),
  public.branches_guard(),
  public.customers_default_branch(),
  public.customers_group_flag_guard(),
  public.gateways_branch_guard(),
  public.gateways_group_guard(),
  public.customer_group_members_guard(),
  public.set_alert_comment_updated_at(),
  public.readings_after_insert(),
  public.invoice_lines_changed(),
  public.invoices_guard(),
  public.invoices_guard_delete(),
  public.invoices_recalculate_after(),
  public.payments_settle_invoice()
from public, anon, authenticated;

-- 2. The ownership helpers back the RLS policies, so signed-in customers
--    keep EXECUTE; the anonymous role has no reason to probe them.
--    senso_support_contact stays callable by anon on purpose: the login
--    page shows the support phone and email before sign-in.
revoke execute on function
  public.customer_can_view(uuid),
  public.customer_can_view_sensor(uuid),
  public.customer_owns_sensor(uuid)
from public, anon;

-- 3. Supabase's default grant handed anon and authenticated TRUNCATE,
--    REFERENCES, TRIGGER and MAINTAIN on every table. RLS does not govern
--    TRUNCATE. Strip them now and from future tables.
revoke truncate, references, trigger, maintain
  on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger, maintain on tables from anon, authenticated;

-- 4. The one function without a pinned search_path.
alter function public.set_alert_comment_updated_at() set search_path = public;

-- 5. Two policies evaluated auth.uid() per row; wrapping it in a subselect
--    lets the planner evaluate it once (Supabase lint 0003).
drop policy if exists customers_update_own_record on customers;
create policy customers_update_own_record on customers
  for update to authenticated
  using (auth_user_id = (select auth.uid()))
  with check (auth_user_id = (select auth.uid()));

drop policy if exists branches_update_own_recipients on branches;
create policy branches_update_own_recipients
  on branches
  for update
  to authenticated
  using (
    exists (
      select 1 from customers c
      where c.id = branches.customer_id
        and c.auth_user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from customers c
      where c.id = branches.customer_id
        and c.auth_user_id = (select auth.uid())
    )
  );

-- 6. Foreign keys without a covering index (advisor lint 0001). The
--    customers one is hit on every sign-in; the rest keep parent deletes
--    from scanning the child table.
create index if not exists customers_auth_user_id_idx on customers (auth_user_id);
create index if not exists sensors_last_reading_id_idx on sensors (last_reading_id);
create index if not exists alert_logs_reading_id_idx on alert_logs (reading_id);
create index if not exists alert_configs_sensor_id_idx on alert_configs (sensor_id);
create index if not exists invoices_subscription_id_idx on invoices (subscription_id);
create index if not exists billing_events_invoice_id_idx on billing_events (invoice_id);
create index if not exists billing_events_subscription_id_idx on billing_events (subscription_id);

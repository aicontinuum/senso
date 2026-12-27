-- Pre-onboarding review, 2026-12-27. Two things found by reading the
-- customer app against the database it talks to. Applied live the same day.
--
-- 1. Comments on "stopped reporting" alerts could never be saved. Those
--    alerts carry sensor_id and no alert_config_id (20260927_groups.sql
--    had to coalesce for the same reason on alert_logs), but the three
--    alert_comments policies joined through alert_config_id, so the row
--    was invisible to the policy and the insert was refused.
--
-- 2. The browser holds the customer's session, so anything the column
--    grants allow can be written with a raw PostgREST call, skipping the
--    validation in /api/account and /api/sensors. Timezone, recipients,
--    thresholds and sensor names now carry the same rules as constraints,
--    so the app's checks are a convenience and the database is the guard.
--    An unknown timezone is the worst of them: Intl.DateTimeFormat throws
--    on it, which would have crashed the alert sender for every customer.

-- ── 1. Alert comments on offline alerts ─────────────────────────────────

create or replace function public.alert_log_sensor(log_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(al.sensor_id, ac.sensor_id)
  from alert_logs al
  left join alert_configs ac on ac.id = al.alert_config_id
  where al.id = log_id;
$$;
revoke execute on function public.alert_log_sensor(uuid) from public, anon;
grant execute on function public.alert_log_sensor(uuid) to authenticated;

drop policy if exists customers_select_own_alert_comments on alert_comments;
create policy customers_select_own_alert_comments on alert_comments
  for select to authenticated
  using (customer_can_view_sensor(alert_log_sensor(alert_log_id)));

drop policy if exists customers_insert_own_alert_comments on alert_comments;
create policy customers_insert_own_alert_comments on alert_comments
  for insert to authenticated
  with check (customer_owns_sensor(alert_log_sensor(alert_log_id)));

drop policy if exists customers_update_own_alert_comments on alert_comments;
create policy customers_update_own_alert_comments on alert_comments
  for update to authenticated
  using (customer_owns_sensor(alert_log_sensor(alert_log_id)));

-- ── 2. Constraints behind the customer-writable columns ─────────────────

-- The same rules as packages/recipients: at most ten, each a plain address.
create or replace function public.recipients_valid(list text[])
returns boolean
language sql
immutable
set search_path = public
as $$
  select list is null or (
    cardinality(list) <= 10
    and not exists (
      select 1 from unnest(list) r
      where length(r) > 254
         or r !~ '^[^\s@,;<>"]+@[^\s@,;<>".]+(\.[^\s@,;<>".]+)+$'
    )
  );
$$;

-- Postgres knows every zone Intl does; an unknown one makes `at time zone`
-- throw, which the exception block turns into false.
create or replace function public.timezone_valid(tz text)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
begin
  if tz is null then return false; end if;
  perform now() at time zone tz;
  return true;
exception when others then
  return false;
end;
$$;

alter table customers
  drop constraint if exists customers_timezone_valid,
  add constraint customers_timezone_valid check (timezone_valid(timezone)),
  drop constraint if exists customers_alert_recipients_valid,
  add constraint customers_alert_recipients_valid check (recipients_valid(alert_recipients));

alter table branches
  drop constraint if exists branches_alert_recipients_valid,
  add constraint branches_alert_recipients_valid check (recipients_valid(alert_recipients));

-- packages/thresholds: THRESHOLD_MIN_C / THRESHOLD_MAX_C.
alter table alert_configs
  drop constraint if exists alert_configs_threshold_range,
  add constraint alert_configs_threshold_range check (threshold between -80 and 100);

-- apps/customer/lib/sensor-name.ts: SENSOR_NAME_MAX_LENGTH.
alter table sensors
  drop constraint if exists sensors_name_length,
  add constraint sensors_name_length check (length(name) between 1 and 60);

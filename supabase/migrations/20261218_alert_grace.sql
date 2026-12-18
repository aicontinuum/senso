-- Threshold emails wait out a grace period, set per customer.
--
-- Today an alert opens on the first reading outside the range and is emailed
-- within five minutes; it closes on the first reading back inside. A door
-- opened for restocking is therefore an email, and a busy kitchen is a dozen
-- of them a day. Nothing about the alert record is wrong — the excursion
-- happened — but the email should mean "this is still going on".
--
-- The alert itself still opens at once (the dashboard turns red, the report
-- shows the excursion). Only the first email waits: the sender does not claim
-- a threshold alert until it has been open for the customer's grace period,
-- and an alert that resolves inside that period is never emailed. Offline
-- alerts are untouched; the sweep already waits 35 minutes of silence.
--
-- One number per customer: 45 minutes (three readings) by default, 0 for a
-- customer who wants every excursion emailed at once, up to four hours.
--
-- Reminders move with it: they were measured from the alert's opening, which
-- with a 45-minute grace would put the "30-minute reminder" five minutes after
-- the first email. They are now measured from the previous email instead:
-- first email at grace, a reminder 30 minutes after it, a last one 2 hours
-- after that, then silence until the alert resolves.
--
-- ⚠️ RUN THIS IN BLOCKS. Pasting a whole migration into the Supabase SQL editor
-- has run only as far as the first `$$`-quoted body and silently skipped the
-- rest. The blocks are marked; the verification queries are at the end.

-- ── Block 1 ── the column ───────────────────────────────────────────────────

alter table customers
  add column if not exists alert_grace_minutes integer not null default 45;

alter table customers drop constraint if exists customers_alert_grace_minutes_check;
alter table customers add constraint customers_alert_grace_minutes_check
  check (alert_grace_minutes between 0 and 240);

comment on column customers.alert_grace_minutes is
  'How long a reading must stay outside its range before the first alert '
  'email is sent. The alert opens at once regardless. 0 emails on the first '
  'reading; 45 (the default) is three readings at the 15-minute interval. '
  'Set by the office on the customer page; the sender reads it in '
  'claim_due_alerts.';

-- Verify: expect one row, integer, default 45, not nullable.
select column_name, data_type, column_default, is_nullable
  from information_schema.columns
 where table_name = 'customers' and column_name = 'alert_grace_minutes';


-- ── Block 2 ── the claim ────────────────────────────────────────────────────
--
-- Same signature and grants as before (20260829_alert_notifications.sql);
-- only the eligibility changes. A threshold alert's customer is reached
-- through alert_configs → sensors → gateways → customers. An alert whose
-- customer cannot be resolved (it should not exist) gets no grace rather
-- than silence: coalesce to 0.

create or replace function claim_due_alerts(
  p_limit integer default 100,
  p_lease_seconds integer default 300
)
returns setof alert_logs
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update alert_logs
     set notifying_at = clock_timestamp()
   where id in (
     select a.id
       from alert_logs a
      where a.is_resolved = false
        -- Not already being sent by another run, unless that run's lease expired.
        and (a.notifying_at is null
             or a.notifying_at < clock_timestamp() - make_interval(secs => p_lease_seconds))
        and (
          -- Never sent: an offline alert at once, a threshold alert once it
          -- has been open for the customer's grace period.
          (a.notify_count = 0
           and (a.kind <> 'threshold'
                or a.triggered_at <= clock_timestamp() - make_interval(mins => coalesce((
                     select c.alert_grace_minutes
                       from alert_configs ac
                       join sensors   s on s.id = ac.sensor_id
                       join gateways  g on g.id = s.gateway_id
                       join customers c on c.id = g.customer_id
                      where ac.id = a.alert_config_id), 0))))
          -- First reminder, 30 minutes after the first email.
          or (a.notify_count = 1 and a.last_notified_at < clock_timestamp() - interval '30 minutes')
          -- Second and last reminder, 2 hours after the first reminder.
          or (a.notify_count = 2 and a.last_notified_at < clock_timestamp() - interval '2 hours')
        )
      order by a.triggered_at
      limit p_limit
      for update skip locked
   )
  returning *;
end;
$$;

revoke all on function claim_due_alerts(integer, integer) from public;
grant execute on function claim_due_alerts(integer, integer) to service_role;

-- Verify: expect one row whose definition mentions alert_grace_minutes.
select proname, prosecdef, position('alert_grace_minutes' in prosrc) > 0 as reads_grace
  from pg_proc
 where proname = 'claim_due_alerts';

-- Verify: the office's accounts all carry the default. Expect every row at 45.
select name, alert_grace_minutes from customers order by name;

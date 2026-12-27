-- Offline alerts after a platform outage, 2026-12-27. Applied live same day.
--
-- The sweep holds while the platform is down, but the moment the VPS pulse
-- returned it compared every sensor against the 35-minute window and every
-- sensor was stale by the length of the outage. Customers were then emailed
-- "sensor offline, check the battery" about Senso's own downtime, before
-- readings had a chance to resume (on 2026-10-17 a gateway was power-cycled
-- for nothing). The sweep now remembers when it last saw the platform down
-- and opens no offline alert until a full window has passed since then;
-- closing and stranded-alert cleanup are untouched.

alter table platform_status
  add column if not exists down_last_seen_at timestamptz;

comment on column platform_status.down_last_seen_at is
  'Last time the sweep found platform_is_down() true. No offline alert opens until 35 minutes after it.';

create or replace function sweep_offline_sensors()
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  started   timestamptz := clock_timestamp();
  cutoff    timestamptz := now() - interval '35 minutes';
  last_down timestamptz;
  opened    integer := 0;
  closed    integer := 0;
  stranded  integer := 0;
  result    jsonb;
begin
  if platform_is_down() then
    update platform_status set down_last_seen_at = now() where id = true;
    result := jsonb_build_object('skipped', 'platform_down');
    insert into job_runs (job, started_at, finished_at, ok, detail)
    values ('sweep', started, clock_timestamp(), true, result);
    return result;
  end if;

  select down_last_seen_at into last_down from platform_status where id = true;

  -- Opening waits out one window after a recovery; a sensor still silent
  -- 35 minutes after the platform came back is silent on its own account.
  if last_down is null or last_down < cutoff then
    with ins as (
      insert into alert_logs (kind, sensor_id, triggered_at, is_resolved)
      select 'sensor_offline', s.id, coalesce(s.last_reading_at, s.commissioned_at), false
        from sensors s
       where s.decommissioned_at is null
         and s.commissioned_at is not null
         and coalesce(s.last_reading_at, s.commissioned_at) < cutoff
      on conflict (sensor_id) where is_resolved = false and kind = 'sensor_offline'
      do nothing
      returning 1
    )
    select count(*) into opened from ins;
  end if;

  with upd as (
    update alert_logs a
       set is_resolved = true, resolved_at = now()
      from sensors s
     where a.sensor_id = s.id
       and a.kind = 'sensor_offline'
       and a.is_resolved = false
       and (s.last_reading_at >= cutoff
            or s.decommissioned_at is not null
            or s.commissioned_at is null)
    returning 1
  )
  select count(*) into closed from upd;

  with upd as (
    update alert_logs a
       set is_resolved = true, resolved_at = now()
      from alert_configs c
      join sensors s on s.id = c.sensor_id
     where a.alert_config_id = c.id
       and a.kind = 'threshold'
       and a.is_resolved = false
       and (s.decommissioned_at is not null or s.commissioned_at is null)
    returning 1
  )
  select count(*) into stranded from upd;

  result := jsonb_build_object(
    'sensorsOffline', opened, 'offlineClosed', closed, 'strandedAlertsClosed', stranded,
    'openingHeld', (last_down is not null and last_down >= cutoff));

  insert into job_runs (job, started_at, finished_at, ok, detail)
  values ('sweep', started, clock_timestamp(), true, result);

  update platform_status set sweep_last_ok_at = clock_timestamp() where id = true;

  return result;
end;
$$;

revoke all on function sweep_offline_sensors() from public;
grant execute on function sweep_offline_sensors() to service_role;

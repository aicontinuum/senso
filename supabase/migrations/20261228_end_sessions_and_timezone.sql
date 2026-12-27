-- Two corrections from the pre-push review, 2026-12-28. Applied live same day.
--
-- 1. Ending a customer's sessions. supabase-js's admin signOut takes a
--    session token, not a user id, so the admin routes that meant to sign a
--    customer out after a password reset or a suspension were doing nothing
--    (the call failed and was only logged). The sessions table is the truth:
--    deleting a user's rows ends every session, the refresh tokens go with
--    them (foreign key, on delete cascade), and the auth server refuses a
--    token whose session no longer exists.

create or replace function public.end_customer_sessions(p_auth_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  ended integer;
begin
  delete from auth.sessions where user_id = p_auth_user_id;
  get diagnostics ended = row_count;
  return ended;
end;
$$;
revoke all on function public.end_customer_sessions(uuid) from public, anon, authenticated;
grant execute on function public.end_customer_sessions(uuid) to service_role;

-- 2. timezone_valid accepted POSIX specs and abbreviations ('EST', 'XYZ5')
--    that Postgres understands and Intl.DateTimeFormat does not, so the
--    constraint did not fully guard the sender. An exact IANA name now.

create or replace function public.timezone_valid(tz text)
returns boolean
language sql
stable
set search_path = public
as $$
  select tz is not null and exists (select 1 from pg_timezone_names where name = tz);
$$;

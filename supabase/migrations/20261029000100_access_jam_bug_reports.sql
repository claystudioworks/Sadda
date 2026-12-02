-- Access check, jam_rooms column grants and bug-report throttling.
-- Taken from the 2026-09-20 production migration (sections 5-7); idempotent.


-- ------------------------------------------------------------------------------
-- 5. banned_entities — stop publishing the ban list (emails / device ids)
-- ------------------------------------------------------------------------------
drop policy if exists "Public can read active bans for access verification" on public.banned_entities;

create or replace function public.check_access_status(
  p_device_id text default null,
  p_user_id   uuid default null,
  p_email     text default null
)
returns table (reason text, reason_ar text)
language sql
stable
security definer
set search_path = public
as $$
  select b.reason, b.reason_ar
  from public.banned_entities b
  where b.is_banned
    and (
      b.target_type = 'all'
      or (b.target_type = 'device_id' and p_device_id is not null and b.target_value = p_device_id)
      or (b.target_type = 'user_id'   and p_user_id   is not null and b.target_value = p_user_id::text)
      or (b.target_type = 'email'     and p_email     is not null and lower(b.target_value) = lower(p_email))
    )
  limit 1;
$$;

revoke all on function public.check_access_status(text, uuid, text) from public;
grant execute on function public.check_access_status(text, uuid, text) to anon, authenticated;

-- Belt and braces: even if a future migration re-adds a permissive read policy,
-- the ban list is never selectable by a client role.
revoke select on public.banned_entities from anon, authenticated;
grant usage on schema public to anon, authenticated;

-- ------------------------------------------------------------------------------
-- 6. jam_rooms — stop exposing the host's user id
-- ------------------------------------------------------------------------------
-- The website selects explicit columns (updated in the same commit), so the
-- host uuid is no longer part of any public read.
-- Anonymous visitors only need the display metadata. `host_id` is the host's
-- auth uuid and is not used by any public screen.
-- (authenticated keeps table-level SELECT because the desktop host filters on
--  `host_id` when deactivating its own room, which requires SELECT on that column)
revoke select on public.jam_rooms from public;
revoke select on public.jam_rooms from anon;
grant select (code, host_username, current_track, listener_count, is_active, last_active_at, created_at)
  on public.jam_rooms to anon;
grant select on public.jam_rooms to authenticated;
grant insert, update, delete on public.jam_rooms to authenticated;

-- ------------------------------------------------------------------------------
-- 7. bug_reports — bound the payload and throttle anonymous spam
-- ------------------------------------------------------------------------------
-- Guest submissions are a product requirement (the desktop app sends them),
-- so instead of blocking them we cap the size and rate-limit per device/email.
alter table public.bug_reports drop constraint if exists bug_reports_payload_len;
alter table public.bug_reports
  add constraint bug_reports_payload_len check (
    char_length(what_happened) between 3 and 5000
    and char_length(where_it_happened) between 1 and 1000
    and char_length(expected_behaviour) between 1 and 5000
    and (email is null or char_length(email) <= 320)
    and jsonb_array_length(coalesce(logs, '[]'::jsonb)) <= 500
  );

-- A row may only claim a user id that belongs to the caller.
drop policy if exists "Anyone can submit bug reports" on public.bug_reports;
create policy "Anyone can submit bug reports"
  on public.bug_reports for insert
  with check (user_id is null or user_id = auth.uid());

create or replace function public.throttle_bug_reports()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.device_id is not null and exists (
    select 1 from public.bug_reports b
    where b.device_id = new.device_id
      and b.created_at > now() - interval '60 seconds'
  ) then
    raise exception 'rate_limited' using errcode = '53400';
  end if;

  if new.email is not null and exists (
    select 1 from public.bug_reports b
    where lower(b.email) = lower(new.email)
      and b.created_at > now() - interval '60 seconds'
  ) then
    raise exception 'rate_limited' using errcode = '53400';
  end if;

  return new;
end;
$$;

drop trigger if exists bug_reports_throttle on public.bug_reports;
create trigger bug_reports_throttle
  before insert on public.bug_reports
  for each row execute function public.throttle_bug_reports();


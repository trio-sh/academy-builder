-- Phase F. (1) A real attendance record: who was in a meeting, when they first came in, when they were last seen, and for how many minutes, written by the system (not by the AI), kept after the meeting
-- (even if the host later deletes the meeting; the row carries its own copy of the title, kind and date). (2) The host can move or cancel a scheduled meeting.

-- ---------- attendance
create table if not exists public.meeting_attendance (
  meeting_id uuid not null,
  person_id uuid not null,                     -- an account's id, or a guest's id (guests have no account)
  meeting_title text not null,
  meeting_kind text not null,
  held_at timestamptz not null,                -- the scheduled start, or when it was made
  display_name text not null,
  is_guest boolean not null default false,
  member_role text not null,                   -- host | guest
  first_joined_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  left_at timestamptz,                         -- set when the person leaves; if they just close the page, the last time they were seen stands in
  seconds integer not null default 0,
  primary key (meeting_id, person_id)
);
create index if not exists meeting_attendance_held_idx on public.meeting_attendance (held_at desc);
create index if not exists meeting_attendance_person_idx on public.meeting_attendance (person_id, held_at desc);
alter table public.meeting_attendance enable row level security;          -- no policy: read only through the functions below (and by the server)
revoke all on public.meeting_attendance from public, anon, authenticated;

-- the browser says "I am in the room" about every 30 seconds, and once more when the person leaves. A person who was let in (the host always is) and a meeting that is open: otherwise nothing is recorded and nothing is said.
-- Time is counted between pings, at most 75 seconds at a time, so a closed laptop does not run up minutes; time away after leaving is not counted.
create or replace function public.meeting_attendance_ping(p_meeting uuid, p_leaving boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.meetings; nm text; mr text;
begin
  if me is null or not public.meeting_admitted(p_meeting, me) then return; end if;
  select * into m from public.meetings where meeting_id = p_meeting and status = 'open'; if not found then return; end if;
  select r.display_name, r.member_role into nm, mr from public.meeting_roster(p_meeting) r where r.user_id = me;
  if nm is null then return; end if;
  insert into public.meeting_attendance(meeting_id, person_id, meeting_title, meeting_kind, held_at, display_name, is_guest, member_role, left_at)
    values (p_meeting, me, m.title, m.kind, coalesce(m.starts_at, m.created_at), nm, exists (select 1 from public.meeting_guests g where g.guest_id = me and g.meeting_id = p_meeting), mr, case when p_leaving then now() end)
  on conflict (meeting_id, person_id) do update set
    seconds = public.meeting_attendance.seconds + case when public.meeting_attendance.left_at is null then least(floor(extract(epoch from now() - public.meeting_attendance.last_seen_at))::integer, 75) else 0 end,
    last_seen_at = now(), left_at = case when p_leaving then now() end, display_name = excluded.display_name, meeting_title = excluded.meeting_title, held_at = excluded.held_at;
end $$;

-- who was in this meeting: for the accounts in it (a guest does not see it)
create or replace function public.meeting_attendance_list(p_meeting uuid) returns table (person_id uuid, display_name text, is_guest boolean, member_role text, first_joined_at timestamptz, left_at timestamptz, minutes integer)
language sql stable security definer set search_path = public as $$
  select a.person_id, a.display_name, a.is_guest, a.member_role, a.first_joined_at, coalesce(a.left_at, a.last_seen_at), (a.seconds + 30) / 60
    from public.meeting_attendance a
   where a.meeting_id = p_meeting and public.meeting_member(p_meeting) and not exists (select 1 from public.meeting_guests g where g.guest_id = auth.uid())
   order by a.first_joined_at
$$;

-- administrators: attendance across meetings, for a period (the record the organisation keeps)
create or replace function public.meeting_attendance_report(p_from timestamptz default null, p_to timestamptz default null) returns table
  (meeting_id uuid, meeting_title text, meeting_kind text, held_at timestamptz, person_id uuid, display_name text, is_guest boolean, member_role text, first_joined_at timestamptz, left_at timestamptz, minutes integer)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'ATTENDANCE_ADMIN_ONLY'; end if;
  return query select a.meeting_id, a.meeting_title, a.meeting_kind, a.held_at, a.person_id, a.display_name, a.is_guest, a.member_role, a.first_joined_at, coalesce(a.left_at, a.last_seen_at), (a.seconds + 30) / 60
    from public.meeting_attendance a where (p_from is null or a.held_at >= p_from) and (p_to is null or a.held_at < p_to) order by a.held_at desc, a.display_name limit 5000;
end $$;

-- ---------- moving and cancelling a scheduled meeting (the host)
alter table public.meetings add column if not exists cancelled_at timestamptz;
alter table public.meetings add column if not exists schedule_version integer not null default 0;     -- goes up each time the time changes or the meeting is cancelled (calendar programs use it to take the newest)

create or replace function public.meeting_reschedule(p_meeting uuid, p_start timestamptz, p_duration integer default null, p_timezone text default null) returns void
language plpgsql security definer set search_path = public as $$
declare m public.meetings;
begin
  select * into m from public.meetings where meeting_id = p_meeting and host_id = auth.uid();
  if not found then raise exception 'MEETING_HOST_ONLY'; end if;
  if m.status <> 'open' then raise exception 'MEETING_ALREADY_ENDED'; end if;
  if m.starts_at is null then raise exception 'MEETING_NOT_SCHEDULED'; end if;
  if p_start is null or p_start < now() - interval '5 minutes' then raise exception 'MEETING_START_IN_THE_PAST'; end if;
  if p_duration is not null and p_duration not between 5 and 480 then raise exception 'MEETING_DURATION_INVALID'; end if;
  if p_timezone is not null and not exists (select 1 from pg_timezone_names n where n.name = p_timezone) then raise exception 'MEETING_TIMEZONE_INVALID'; end if;
  update public.meetings set starts_at = p_start, duration_minutes = coalesce(p_duration, duration_minutes), timezone = coalesce(p_timezone, timezone), schedule_version = schedule_version + 1 where meeting_id = p_meeting;
end $$;

-- cancelling is for a meeting nobody has been in: one that has been held is ended instead. No summary is made for a cancelled meeting.
create or replace function public.meeting_cancel(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m public.meetings;
begin
  select * into m from public.meetings where meeting_id = p_meeting and host_id = auth.uid();
  if not found then raise exception 'MEETING_HOST_ONLY'; end if;
  if m.status <> 'open' then raise exception 'MEETING_ALREADY_ENDED'; end if;
  if m.starts_at is null then raise exception 'MEETING_NOT_SCHEDULED'; end if;
  if exists (select 1 from public.meeting_attendance a where a.meeting_id = p_meeting) then raise exception 'MEETING_ALREADY_HELD'; end if;
  update public.meetings set status = 'ended', ended_at = now(), cancelled_at = now(), wrapup_status = 'skipped', schedule_version = schedule_version + 1 where meeting_id = p_meeting;
end $$;

revoke all on function public.meeting_attendance_ping(uuid, boolean), public.meeting_attendance_list(uuid), public.meeting_attendance_report(timestamptz, timestamptz), public.meeting_reschedule(uuid, timestamptz, integer, text), public.meeting_cancel(uuid) from public, anon;
grant execute on function public.meeting_attendance_ping(uuid, boolean) to authenticated, meeting_guest;
grant execute on function public.meeting_attendance_list(uuid), public.meeting_attendance_report(timestamptz, timestamptz), public.meeting_reschedule(uuid, timestamptz, integer, text), public.meeting_cancel(uuid) to authenticated;
notify pgrst, 'reload schema';

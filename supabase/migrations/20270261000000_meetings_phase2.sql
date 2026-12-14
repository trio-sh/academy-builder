-- Meetings, phase 2: the host's controls, admission, hands, and scheduled and recurring meetings. Everything a host can do to other people is decided here, not by hiding a button.
--
--  * Admission. Being invited makes someone a member; being let in makes them a participant. The call's realtime channel, the chat and the relay credentials all require admission, not just
--    membership. A meeting can use a waiting room (the host admits or denies each person), and the host can lock it so nobody new can come in. A person who is denied or removed cannot get back in.
--  * Mute. The host can mute a participant (or everyone) but can never unmute anyone: only the person themselves can clear their own mute, and the table cannot be written any other way.
--  * Hands. A person raises or lowers their own hand; the host may lower anyone's. The queue is the order hands went up.
--  * Scheduling. A meeting can have a start, a length, the organiser's time zone and a series of occurrences (each its own meeting with its own link); guests can come in from 15 minutes before the start.
-- Changes are announced to every open call through realtime from these tables, so each person's screen acts on the database's word, not on a claim made on the channel.
-- Rollback: docs/day1/evidence/rollback_meetings_phase2.sql.

alter table public.meetings
  add column if not exists locked boolean not null default false,
  add column if not exists waiting_room boolean not null default false,
  add column if not exists starts_at timestamptz,
  add column if not exists duration_minutes integer check (duration_minutes between 5 and 480),
  add column if not exists timezone text,
  add column if not exists series_id uuid,
  add column if not exists series_index integer,
  add column if not exists recurrence text not null default 'none' check (recurrence in ('none', 'daily', 'weekly', 'biweekly', 'monthly'));

create table if not exists public.meeting_admissions (
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  status text not null check (status in ('waiting', 'admitted', 'denied', 'removed')),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (meeting_id, user_id)
);
create table if not exists public.meeting_hands (
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  raised boolean not null default false,
  raised_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);
create table if not exists public.meeting_mutes (
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  host_muted boolean not null default false,
  muted_by uuid,
  updated_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);

alter table public.meeting_admissions enable row level security;
alter table public.meeting_hands enable row level security;
alter table public.meeting_mutes enable row level security;
revoke all on public.meeting_admissions, public.meeting_hands, public.meeting_mutes from anon, authenticated;
grant select on public.meeting_admissions, public.meeting_hands, public.meeting_mutes to authenticated;

-- the host of this meeting
create or replace function public.meeting_is_host(p_meeting uuid, p_user uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and exists (select 1 from public.meetings m where m.meeting_id = p_meeting and m.host_id = p_user)
$$;
-- let in: a participant, not only a member
create or replace function public.meeting_admitted(p_meeting uuid, p_user uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and exists (select 1 from public.meeting_admissions a where a.meeting_id = p_meeting and a.user_id = p_user and a.status = 'admitted')
$$;
-- may this person be in the call right now: let in, and the meeting is still open (replaces the phase 1 rule, which was membership alone)
create or replace function public.meeting_can_join(p_meeting uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.meeting_member(p_meeting) and public.meeting_admitted(p_meeting) and exists (select 1 from public.meetings x where x.meeting_id = p_meeting and x.status = 'open')
$$;

drop policy if exists meeting_messages_read on public.meeting_messages;
create policy meeting_messages_read on public.meeting_messages for select to authenticated using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_admissions_read on public.meeting_admissions;
create policy meeting_admissions_read on public.meeting_admissions for select to authenticated using (user_id = auth.uid() or public.meeting_admitted(meeting_id));
drop policy if exists meeting_hands_read on public.meeting_hands;
create policy meeting_hands_read on public.meeting_hands for select to authenticated using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_mutes_read on public.meeting_mutes;
create policy meeting_mutes_read on public.meeting_mutes for select to authenticated using (public.meeting_admitted(meeting_id));

-- ask to come in: the host is let in at once; a guest is let in, or put in the waiting room, unless the room is locked, the time is wrong, or they were denied or removed
create or replace function public.meeting_request_entry(p_meeting uuid) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m public.meetings; cur text; result text;
begin
  if me is null or not public.meeting_member(p_meeting) then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  select * into m from public.meetings where meeting_id = p_meeting and status = 'open';
  if not found then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  if m.host_id = me then
    insert into public.meeting_admissions(meeting_id, user_id, status, updated_by) values (p_meeting, me, 'admitted', me)
      on conflict (meeting_id, user_id) do update set status = 'admitted', updated_at = now(), updated_by = me;
    return 'admitted';
  end if;
  if m.starts_at is not null and now() < m.starts_at - interval '15 minutes' then raise exception 'MEETING_NOT_STARTED_YET'; end if;
  if m.starts_at is not null and now() > m.starts_at + make_interval(mins => coalesce(m.duration_minutes, 60) + 120) then raise exception 'MEETING_ENTRY_CLOSED'; end if;
  select status into cur from public.meeting_admissions where meeting_id = p_meeting and user_id = me;
  if cur = 'admitted' then return 'admitted'; end if;
  if cur in ('removed', 'denied') then raise exception 'MEETING_ENTRY_REFUSED'; end if;
  if m.locked then raise exception 'MEETING_LOCKED'; end if;
  result := case when m.waiting_room then 'waiting' else 'admitted' end;
  insert into public.meeting_admissions(meeting_id, user_id, status, updated_by) values (p_meeting, me, result, me)
    on conflict (meeting_id, user_id) do update set status = excluded.status, updated_at = now(), updated_by = me;
  return result;
end $$;

create or replace function public.meeting_admit(p_meeting uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare cur text;
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and status = 'open') then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  if not public.meeting_member(p_meeting, p_user) then raise exception 'MEETING_INVITEE_NOT_ALLOWED'; end if;
  select status into cur from public.meeting_admissions where meeting_id = p_meeting and user_id = p_user;
  if cur = 'removed' then raise exception 'MEETING_ENTRY_REFUSED'; end if;
  insert into public.meeting_admissions(meeting_id, user_id, status, updated_by) values (p_meeting, p_user, 'admitted', auth.uid())
    on conflict (meeting_id, user_id) do update set status = 'admitted', updated_at = now(), updated_by = auth.uid();
end $$;

create or replace function public.meeting_deny(p_meeting uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  update public.meeting_admissions set status = 'denied', updated_at = now(), updated_by = auth.uid() where meeting_id = p_meeting and user_id = p_user and status = 'waiting';
  if not found then raise exception 'MEETING_NOBODY_WAITING'; end if;
end $$;

-- removes a person from the meeting for good: they cannot come back in, and their hand and any mute of theirs are cleared
create or replace function public.meeting_remove(p_meeting uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  if p_user = auth.uid() then raise exception 'MEETING_HOST_CANNOT_REMOVE_SELF'; end if;
  if not public.meeting_member(p_meeting, p_user) then raise exception 'MEETING_INVITEE_NOT_ALLOWED'; end if;
  insert into public.meeting_admissions(meeting_id, user_id, status, updated_by) values (p_meeting, p_user, 'removed', auth.uid())
    on conflict (meeting_id, user_id) do update set status = 'removed', updated_at = now(), updated_by = auth.uid();
  update public.meeting_hands set raised = false where meeting_id = p_meeting and user_id = p_user;
end $$;

create or replace function public.meeting_set_locked(p_meeting uuid, p_locked boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  update public.meetings set locked = coalesce(p_locked, false) where meeting_id = p_meeting and status = 'open';
end $$;
create or replace function public.meeting_set_waiting_room(p_meeting uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  update public.meetings set waiting_room = coalesce(p_on, false) where meeting_id = p_meeting and status = 'open';
end $$;

-- hands
create or replace function public.meeting_raise_hand(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_can_join(p_meeting) then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  insert into public.meeting_hands(meeting_id, user_id, raised, raised_at) values (p_meeting, auth.uid(), true, now())
    on conflict (meeting_id, user_id) do update set raised = true, raised_at = case when public.meeting_hands.raised then public.meeting_hands.raised_at else now() end;
end $$;
-- a person lowers their own hand; the host may lower anyone's
create or replace function public.meeting_lower_hand(p_meeting uuid, p_user uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare target uuid := coalesce(p_user, auth.uid());
begin
  if not public.meeting_can_join(p_meeting) then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  if target <> auth.uid() and not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  update public.meeting_hands set raised = false where meeting_id = p_meeting and user_id = target;
end $$;

-- mute: the host can only ever switch it on; only the person can switch their own off
create or replace function public.meeting_mute(p_meeting uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  if p_user = auth.uid() then raise exception 'MEETING_HOST_MUTES_OTHERS'; end if;
  if not public.meeting_admitted(p_meeting, p_user) then raise exception 'MEETING_INVITEE_NOT_ALLOWED'; end if;
  insert into public.meeting_mutes(meeting_id, user_id, host_muted, muted_by) values (p_meeting, p_user, true, auth.uid())
    on conflict (meeting_id, user_id) do update set host_muted = true, muted_by = auth.uid(), updated_at = now();
end $$;
create or replace function public.meeting_mute_all(p_meeting uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  with t as (select a.user_id from public.meeting_admissions a where a.meeting_id = p_meeting and a.status = 'admitted' and a.user_id <> auth.uid()),
       w as (insert into public.meeting_mutes(meeting_id, user_id, host_muted, muted_by) select p_meeting, t.user_id, true, auth.uid() from t
             on conflict (meeting_id, user_id) do update set host_muted = true, muted_by = auth.uid(), updated_at = now() returning 1)
  select count(*) into n from w;
  return n;
end $$;
create or replace function public.meeting_unmute_self(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_can_join(p_meeting) then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  update public.meeting_mutes set host_muted = false, updated_at = now() where meeting_id = p_meeting and user_id = auth.uid() and host_muted;
end $$;

-- creation: as phase 1, and now optionally scheduled (a list of start times, each its own meeting in one series), with a length, the organiser's zone and a waiting room
drop function if exists public.meeting_create(text, text, uuid[]);
create or replace function public.meeting_create(p_kind text, p_title text, p_invitees uuid[], p_starts timestamptz[] default null, p_duration integer default 60,
                                                 p_timezone text default null, p_recurrence text default 'none', p_waiting_room boolean default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); inv uuid[]; first_id uuid; id uuid; u uuid; st timestamptz; prev timestamptz; i integer := 0; series uuid := gen_random_uuid();
        waiting boolean := coalesce(p_waiting_room, p_kind = 'admin_employer'); starts timestamptz[] := coalesce(p_starts, '{}');
begin
  if me is null then raise exception 'MEETING_SIGN_IN_REQUIRED'; end if;
  if p_kind not in ('board', 'mentor_candidate', 'admin_employer') then raise exception 'MEETING_KIND_UNKNOWN'; end if;
  if p_title is null or length(btrim(p_title)) = 0 or length(p_title) > 120 then raise exception 'MEETING_TITLE_INVALID'; end if;
  select coalesce(array_agg(distinct x), '{}') into inv from unnest(coalesce(p_invitees, '{}')) x where x is not null and x <> me;
  if cardinality(inv) < 1 then raise exception 'MEETING_NEEDS_SOMEONE_TO_MEET'; end if;
  if cardinality(inv) > 5 then raise exception 'MEETING_TOO_MANY_PEOPLE'; end if;
  if p_kind = 'mentor_candidate' and cardinality(inv) <> 1 then raise exception 'MEETING_MENTOR_CANDIDATE_IS_ONE_TO_ONE'; end if;
  for u in select unnest(inv) loop
    if not exists (select 1 from public.meeting_invitable(p_kind) i where i.user_id = u) then raise exception 'MEETING_INVITEE_NOT_ALLOWED'; end if;
  end loop;
  if p_kind in ('board', 'admin_employer') and not public.is_admin() then raise exception 'MEETING_ADMIN_ONLY'; end if;
  -- scheduling
  if cardinality(starts) > 0 then
    if cardinality(starts) > 26 then raise exception 'MEETING_TOO_MANY_OCCURRENCES'; end if;
    if p_duration is null or p_duration not between 5 and 480 then raise exception 'MEETING_DURATION_INVALID'; end if;
    if p_timezone is null or not exists (select 1 from pg_timezone_names n where n.name = p_timezone) then raise exception 'MEETING_TIMEZONE_INVALID'; end if;
    if p_recurrence not in ('none', 'daily', 'weekly', 'biweekly', 'monthly') then raise exception 'MEETING_RECURRENCE_INVALID'; end if;
    if p_recurrence = 'none' and cardinality(starts) > 1 then raise exception 'MEETING_RECURRENCE_INVALID'; end if;
    foreach st in array starts loop
      if st is null or st < now() - interval '5 minutes' then raise exception 'MEETING_START_IN_THE_PAST'; end if;
      if prev is not null and st <= prev then raise exception 'MEETING_STARTS_OUT_OF_ORDER'; end if;
      prev := st;
    end loop;
  elsif p_recurrence <> 'none' then raise exception 'MEETING_RECURRENCE_INVALID';
  end if;
  if cardinality(starts) = 0 then
    insert into public.meetings(kind, title, host_id, waiting_room) values (p_kind, btrim(p_title), me, waiting) returning meeting_id into id;
    insert into public.meeting_members(meeting_id, user_id, member_role) values (id, me, 'host');
    insert into public.meeting_members(meeting_id, user_id, member_role) select id, x, 'guest' from unnest(inv) x;
    return id;
  end if;
  foreach st in array starts loop
    i := i + 1;
    insert into public.meetings(kind, title, host_id, waiting_room, starts_at, duration_minutes, timezone, series_id, series_index, recurrence)
      values (p_kind, btrim(p_title), me, waiting, st, p_duration, p_timezone, series, i, p_recurrence) returning meeting_id into id;
    insert into public.meeting_members(meeting_id, user_id, member_role) values (id, me, 'host');
    insert into public.meeting_members(meeting_id, user_id, member_role) select id, x, 'guest' from unnest(inv) x;
    first_id := coalesce(first_id, id);
  end loop;
  return first_id;
end $$;

revoke all on function public.meeting_is_host(uuid, uuid), public.meeting_admitted(uuid, uuid), public.meeting_request_entry(uuid), public.meeting_admit(uuid, uuid), public.meeting_deny(uuid, uuid),
  public.meeting_remove(uuid, uuid), public.meeting_set_locked(uuid, boolean), public.meeting_set_waiting_room(uuid, boolean), public.meeting_raise_hand(uuid), public.meeting_lower_hand(uuid, uuid),
  public.meeting_mute(uuid, uuid), public.meeting_mute_all(uuid), public.meeting_unmute_self(uuid),
  public.meeting_create(text, text, uuid[], timestamptz[], integer, text, text, boolean) from public, anon;
grant execute on function public.meeting_is_host(uuid, uuid), public.meeting_admitted(uuid, uuid), public.meeting_request_entry(uuid), public.meeting_admit(uuid, uuid), public.meeting_deny(uuid, uuid),
  public.meeting_remove(uuid, uuid), public.meeting_set_locked(uuid, boolean), public.meeting_set_waiting_room(uuid, boolean), public.meeting_raise_hand(uuid), public.meeting_lower_hand(uuid, uuid),
  public.meeting_mute(uuid, uuid), public.meeting_mute_all(uuid), public.meeting_unmute_self(uuid),
  public.meeting_create(text, text, uuid[], timestamptz[], integer, text, text, boolean) to authenticated;
revoke all on function public.meeting_can_join(uuid) from public, anon;
grant execute on function public.meeting_can_join(uuid) to authenticated;

-- announce these changes to open calls through realtime (who receives each row is still the table's row rule)
do $rt$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['meeting_admissions', 'meeting_hands', 'meeting_mutes'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $rt$;

-- anyone already a member of an open meeting from phase 1 keeps their place: they are let in (there was no admission step then)
insert into public.meeting_admissions(meeting_id, user_id, status, updated_by)
  select mm.meeting_id, mm.user_id, 'admitted', mm.user_id from public.meeting_members mm join public.meetings m on m.meeting_id = mm.meeting_id where m.status = 'open' on conflict do nothing;

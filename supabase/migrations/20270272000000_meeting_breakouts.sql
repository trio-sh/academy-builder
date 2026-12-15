-- Breakout rooms: the host splits a meeting into 2 to 10 rooms, puts people in them (or lets people choose), optionally with a time limit, and closes them to bring everyone back to the main room.
-- A room is a separate set of direct connections inside the same meeting: the call only connects people who are in the same room (the room travels in each person's presence on the meeting's channel). The assignment lives here,
-- so accounts and guests alike see it live. It is a convenience, not a secret: everyone in the meeting can see who is in which room. Chat stays shared. Nothing here is ever deleted except with the meeting.
create table if not exists public.meeting_breakouts (
  meeting_id uuid primary key references public.meetings(meeting_id) on delete cascade,
  status text not null default 'closed' check (status in ('open', 'closed')),
  room_names text[] not null default '{}',
  allow_choice boolean not null default false,
  ends_at timestamptz,
  started_at timestamptz,
  closed_at timestamptz,
  round integer not null default 0
);
create table if not exists public.meeting_breakout_assignments (
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  user_id uuid not null,                        -- an account or a guest
  room integer,                                 -- 1 to the number of rooms; null = the main room
  updated_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);
alter table public.meeting_breakouts enable row level security;
alter table public.meeting_breakout_assignments enable row level security;
revoke all on public.meeting_breakouts, public.meeting_breakout_assignments from public, anon, authenticated;
grant select on public.meeting_breakouts, public.meeting_breakout_assignments to authenticated, meeting_guest;
drop policy if exists meeting_breakouts_read on public.meeting_breakouts;
create policy meeting_breakouts_read on public.meeting_breakouts for select to authenticated, meeting_guest using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_breakout_assignments_read on public.meeting_breakout_assignments;
create policy meeting_breakout_assignments_read on public.meeting_breakout_assignments for select to authenticated, meeting_guest using (public.meeting_admitted(meeting_id));

-- the host opens the rooms: names, who goes where ({"<person id>": <room number>}; anyone not listed stays in the main room), a time limit in minutes (or none), and whether people may choose their own room
create or replace function public.meeting_breakout_start(p_meeting uuid, p_names text[], p_assign jsonb default '{}'::jsonb, p_minutes integer default null, p_allow_choice boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare n integer := coalesce(cardinality(p_names), 0); k text; v text; u uuid; r integer; nm text;
begin
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = auth.uid()) then raise exception 'MEETING_HOST_ONLY'; end if;
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and status = 'open') then raise exception 'MEETING_ALREADY_ENDED'; end if;
  if n < 2 or n > 10 then raise exception 'BREAKOUT_ROOM_COUNT_INVALID'; end if;
  foreach nm in array p_names loop if nm is null or length(btrim(nm)) not between 1 and 40 then raise exception 'BREAKOUT_ROOM_NAME_INVALID'; end if; end loop;
  if p_minutes is not null and p_minutes not between 1 and 120 then raise exception 'BREAKOUT_MINUTES_INVALID'; end if;
  if p_assign is null or jsonb_typeof(p_assign) <> 'object' then raise exception 'BREAKOUT_ASSIGN_INVALID'; end if;
  insert into public.meeting_breakouts(meeting_id, status, room_names, allow_choice, ends_at, started_at, closed_at, round)
    values (p_meeting, 'open', (select array_agg(btrim(x)) from unnest(p_names) x), coalesce(p_allow_choice, false), case when p_minutes is null then null else now() + make_interval(mins => p_minutes) end, now(), null, 1)
  on conflict (meeting_id) do update set status = 'open', room_names = excluded.room_names, allow_choice = excluded.allow_choice, ends_at = excluded.ends_at, started_at = now(), closed_at = null, round = public.meeting_breakouts.round + 1;
  update public.meeting_breakout_assignments set room = null, updated_at = now() where meeting_id = p_meeting and room is not null;
  for k, v in select key, value from jsonb_each_text(p_assign) loop
    begin u := k::uuid; r := v::integer; exception when others then raise exception 'BREAKOUT_ASSIGN_INVALID'; end;
    if r < 1 or r > n then raise exception 'BREAKOUT_ASSIGN_INVALID'; end if;
    if not public.meeting_admitted(p_meeting, u) then raise exception 'BREAKOUT_PERSON_NOT_IN_MEETING'; end if;
    insert into public.meeting_breakout_assignments(meeting_id, user_id, room) values (p_meeting, u, r)
      on conflict (meeting_id, user_id) do update set room = excluded.room, updated_at = now();
  end loop;
end $$;

-- the host moves one person (themselves included) to a room, or back to the main room (room null), while the rooms are open
create or replace function public.meeting_breakout_move(p_meeting uuid, p_user uuid, p_room integer) returns void
language plpgsql security definer set search_path = public as $$
declare b public.meeting_breakouts;
begin
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = auth.uid()) then raise exception 'MEETING_HOST_ONLY'; end if;
  select * into b from public.meeting_breakouts where meeting_id = p_meeting and status = 'open'; if not found then raise exception 'BREAKOUT_NOT_OPEN'; end if;
  if p_room is not null and p_room not between 1 and cardinality(b.room_names) then raise exception 'BREAKOUT_ASSIGN_INVALID'; end if;
  if not public.meeting_admitted(p_meeting, p_user) then raise exception 'BREAKOUT_PERSON_NOT_IN_MEETING'; end if;
  insert into public.meeting_breakout_assignments(meeting_id, user_id, room) values (p_meeting, p_user, p_room)
    on conflict (meeting_id, user_id) do update set room = excluded.room, updated_at = now();
end $$;

-- a person picks their own room (or the main room), only if the host allowed it and the rooms are open; the host may always
create or replace function public.meeting_breakout_choose(p_meeting uuid, p_room integer) returns void
language plpgsql security definer set search_path = public as $$
declare b public.meeting_breakouts; me uuid := auth.uid();
begin
  if me is null or not public.meeting_admitted(p_meeting, me) then raise exception 'BREAKOUT_PERSON_NOT_IN_MEETING'; end if;
  select * into b from public.meeting_breakouts where meeting_id = p_meeting and status = 'open'; if not found then raise exception 'BREAKOUT_NOT_OPEN'; end if;
  if b.ends_at is not null and b.ends_at <= now() then raise exception 'BREAKOUT_NOT_OPEN'; end if;
  if not b.allow_choice and not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = me) then raise exception 'BREAKOUT_CHOICE_NOT_ALLOWED'; end if;
  if p_room is not null and p_room not between 1 and cardinality(b.room_names) then raise exception 'BREAKOUT_ASSIGN_INVALID'; end if;
  insert into public.meeting_breakout_assignments(meeting_id, user_id, room) values (p_meeting, me, p_room)
    on conflict (meeting_id, user_id) do update set room = excluded.room, updated_at = now();
end $$;

-- the host closes the rooms: everyone is back in the main room
create or replace function public.meeting_breakout_close(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = auth.uid()) then raise exception 'MEETING_HOST_ONLY'; end if;
  update public.meeting_breakouts set status = 'closed', closed_at = now() where meeting_id = p_meeting and status = 'open';
  update public.meeting_breakout_assignments set room = null, updated_at = now() where meeting_id = p_meeting and room is not null;
end $$;

-- when the time limit has passed, anyone in the meeting can say so and the rooms close (every screen does when its own clock reaches the end, so it does not depend on the host's)
create or replace function public.meeting_breakout_expire(p_meeting uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.meeting_admitted(p_meeting, auth.uid()) then return false; end if;
  if not exists (select 1 from public.meeting_breakouts where meeting_id = p_meeting and status = 'open' and ends_at is not null and ends_at <= now()) then return false; end if;
  update public.meeting_breakouts set status = 'closed', closed_at = now() where meeting_id = p_meeting and status = 'open';
  update public.meeting_breakout_assignments set room = null, updated_at = now() where meeting_id = p_meeting and room is not null;
  return true;
end $$;

revoke all on function public.meeting_breakout_start(uuid, text[], jsonb, integer, boolean), public.meeting_breakout_move(uuid, uuid, integer), public.meeting_breakout_choose(uuid, integer), public.meeting_breakout_close(uuid), public.meeting_breakout_expire(uuid) from public, anon;
grant execute on function public.meeting_breakout_start(uuid, text[], jsonb, integer, boolean), public.meeting_breakout_move(uuid, uuid, integer), public.meeting_breakout_close(uuid) to authenticated;
grant execute on function public.meeting_breakout_choose(uuid, integer), public.meeting_breakout_expire(uuid) to authenticated, meeting_guest;

do $rt$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['meeting_breakouts', 'meeting_breakout_assignments'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $rt$;
notify pgrst, 'reload schema';

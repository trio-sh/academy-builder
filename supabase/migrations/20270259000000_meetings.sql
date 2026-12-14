-- Meetings, phase 1: live video calls inside the platform for the board, for mentor and candidate pairs, and for administrators with employers.
--
-- Who may be in a meeting is decided here and nowhere else: a meeting has a named list of members, every member of a kind must fit that kind's rule, and the realtime channel the call
-- is signalled on only lets a member of an open meeting in (Realtime Authorization on realtime.messages). Hiding a button is never the control.
--   board             created by an administrator, members are administrators
--   mentor_candidate  created by the mentor or the candidate of an active assignment, the other is the one member
--   admin_employer    created by an administrator, members are employers
-- At most six people (the host and up to five). Writes go through the functions only. Chat is kept with the meeting (it will feed the notes in a later phase).
-- Rollback: docs/day1/evidence/rollback_meetings.sql.

create table if not exists public.meetings (
  meeting_id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('board', 'mentor_candidate', 'admin_employer')),
  title text not null check (length(btrim(title)) between 1 and 120),
  host_id uuid not null references public.profiles(id),
  status text not null default 'open' check (status in ('open', 'ended')),
  created_at timestamptz not null default now(),
  ended_at timestamptz
);

create table if not exists public.meeting_members (
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  member_role text not null check (member_role in ('host', 'guest')),
  added_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);

create table if not exists public.meeting_messages (
  message_id bigserial primary key,
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  sender_id uuid not null references public.profiles(id),
  body text not null check (length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists meeting_messages_meeting_idx on public.meeting_messages (meeting_id, message_id);

alter table public.meetings enable row level security;
alter table public.meeting_members enable row level security;
alter table public.meeting_messages enable row level security;
revoke all on public.meetings, public.meeting_members, public.meeting_messages from anon, authenticated;
revoke all on sequence public.meeting_messages_message_id_seq from anon, authenticated;
grant select on public.meetings, public.meeting_members, public.meeting_messages to authenticated;

-- is this person a member of that meeting (any status)
create or replace function public.meeting_member(p_meeting uuid, p_user uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and exists (select 1 from public.meeting_members m where m.meeting_id = p_meeting and m.user_id = p_user)
$$;

-- may this person be in the call right now: a member, and the meeting is still open
create or replace function public.meeting_can_join(p_meeting uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.meeting_member(p_meeting) and exists (select 1 from public.meetings x where x.meeting_id = p_meeting and x.status = 'open')
$$;

-- the realtime channel for a meeting is named meeting:<id>; only a member of an open meeting may read or write on it
create or replace function public.meeting_topic_allowed(p_topic text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if p_topic is null or p_topic !~ '^meeting:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  return public.meeting_can_join(substr(p_topic, 9)::uuid);
end $$;

drop policy if exists meetings_read on public.meetings;
create policy meetings_read on public.meetings for select to authenticated using (public.meeting_member(meeting_id));
drop policy if exists meeting_members_read on public.meeting_members;
create policy meeting_members_read on public.meeting_members for select to authenticated using (public.meeting_member(meeting_id));
drop policy if exists meeting_messages_read on public.meeting_messages;
create policy meeting_messages_read on public.meeting_messages for select to authenticated using (public.meeting_member(meeting_id));

-- the people a person could invite to a meeting of this kind: the same rule the creation function enforces, so the screen offers nothing the server would refuse
create or replace function public.meeting_invitable(p_kind text) returns table (user_id uuid, label text, role text)
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then return; end if;
  if p_kind = 'board' and public.is_admin() then
    return query select p.id, coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email), p.role::text from public.profiles p where p.role = 'admin' and p.is_active and p.id <> me order by 2;
  elsif p_kind = 'admin_employer' and public.is_admin() then
    return query select p.id, coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email), p.role::text from public.profiles p where p.role = 'employer' and p.is_active order by 2;
  elsif p_kind = 'mentor_candidate' then
    return query
      select p.id, coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email), p.role::text
      from public.mentor_assignments a
      join public.mentor_profiles mp on mp.id = a.mentor_id join public.candidate_profiles cp on cp.id = a.candidate_id
      join public.profiles p on p.id = case when mp.profile_id = me then cp.profile_id else mp.profile_id end
      where a.status = 'active' and (mp.profile_id = me or cp.profile_id = me) and p.is_active
      order by 2;
  end if;
end $$;

create or replace function public.meeting_create(p_kind text, p_title text, p_invitees uuid[]) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); inv uuid[]; id uuid; u uuid;
begin
  if me is null then raise exception 'MEETING_SIGN_IN_REQUIRED'; end if;
  if p_kind not in ('board', 'mentor_candidate', 'admin_employer') then raise exception 'MEETING_KIND_UNKNOWN'; end if;
  if p_title is null or length(btrim(p_title)) = 0 or length(p_title) > 120 then raise exception 'MEETING_TITLE_INVALID'; end if;
  select coalesce(array_agg(distinct x), '{}') into inv from unnest(coalesce(p_invitees, '{}')) x where x is not null and x <> me;
  if cardinality(inv) < 1 then raise exception 'MEETING_NEEDS_SOMEONE_TO_MEET'; end if;
  if cardinality(inv) > 5 then raise exception 'MEETING_TOO_MANY_PEOPLE'; end if;
  if p_kind = 'mentor_candidate' and cardinality(inv) <> 1 then raise exception 'MEETING_MENTOR_CANDIDATE_IS_ONE_TO_ONE'; end if;
  -- every invitee must be one the kind allows for this person
  for u in select unnest(inv) loop
    if not exists (select 1 from public.meeting_invitable(p_kind) i where i.user_id = u) then raise exception 'MEETING_INVITEE_NOT_ALLOWED'; end if;
  end loop;
  -- and the creator must be allowed to make this kind
  if p_kind in ('board', 'admin_employer') and not public.is_admin() then raise exception 'MEETING_ADMIN_ONLY'; end if;
  insert into public.meetings(kind, title, host_id) values (p_kind, btrim(p_title), me) returning meeting_id into id;
  insert into public.meeting_members(meeting_id, user_id, member_role) values (id, me, 'host');
  insert into public.meeting_members(meeting_id, user_id, member_role) select id, x, 'guest' from unnest(inv) x;
  return id;
end $$;

-- the host ends the meeting for everyone; nobody can join an ended meeting
create or replace function public.meeting_end(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = auth.uid()) then raise exception 'MEETING_HOST_ONLY'; end if;
  update public.meetings set status = 'ended', ended_at = coalesce(ended_at, now()) where meeting_id = p_meeting;
end $$;

-- the host deletes an ended meeting and everything kept with it
create or replace function public.meeting_delete(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = auth.uid()) then raise exception 'MEETING_HOST_ONLY'; end if;
  if exists (select 1 from public.meetings where meeting_id = p_meeting and status = 'open') then raise exception 'MEETING_END_IT_FIRST'; end if;
  delete from public.meetings where meeting_id = p_meeting;
end $$;

-- chat: kept with the meeting, written by a member of an open meeting as themselves
create or replace function public.meeting_post_message(p_meeting uuid, p_body text) returns bigint
language plpgsql security definer set search_path = public as $$
declare mid bigint;
begin
  if not public.meeting_can_join(p_meeting) then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  insert into public.meeting_messages(meeting_id, sender_id, body) values (p_meeting, auth.uid(), p_body) returning message_id into mid;
  return mid;
end $$;

revoke all on function public.meeting_member(uuid, uuid), public.meeting_can_join(uuid), public.meeting_topic_allowed(text), public.meeting_invitable(text), public.meeting_create(text, text, uuid[]),
  public.meeting_end(uuid), public.meeting_delete(uuid), public.meeting_post_message(uuid, text) from public, anon;
grant execute on function public.meeting_member(uuid, uuid), public.meeting_can_join(uuid), public.meeting_topic_allowed(text), public.meeting_invitable(text), public.meeting_create(text, text, uuid[]),
  public.meeting_end(uuid), public.meeting_delete(uuid), public.meeting_post_message(uuid, text) to authenticated;

-- realtime: the channel policies and the chat feed, only where Realtime exists (a plain throwaway database has no realtime schema)
do $rt$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists meeting_channel_read on realtime.messages';
    execute 'create policy meeting_channel_read on realtime.messages for select to authenticated using (public.meeting_topic_allowed(realtime.topic()))';
    execute 'drop policy if exists meeting_channel_write on realtime.messages';
    execute 'create policy meeting_channel_write on realtime.messages for insert to authenticated with check (public.meeting_topic_allowed(realtime.topic()))';
  end if;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meeting_messages') then
    execute 'alter publication supabase_realtime add table public.meeting_messages';
  end if;
end $rt$;

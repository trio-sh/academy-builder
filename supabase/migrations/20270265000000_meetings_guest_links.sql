-- Meetings, phase 4: a link an administrator can send so an outside guest can join a meeting without an account, like Zoom or Google Meet.
-- A guest is never a user of the app. The server gives a guest a short-lived pass whose role is `meeting_guest`: a role that can reach this one meeting's tables and channel and nothing else in the database.

-- ---------- the guest role
do $r$
begin
  if not exists (select 1 from pg_roles where rolname = 'meeting_guest') then create role meeting_guest nologin noinherit; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticator') then grant meeting_guest to authenticator; end if;
end $r$;
grant usage on schema public to meeting_guest;
do $r$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'grant usage on schema realtime to meeting_guest';
    execute 'grant select, insert on realtime.messages to meeting_guest';
  end if;
end $r$;

-- ---------- a third kind of meeting: open to guests with a link, started by an administrator
alter table public.meetings drop constraint if exists meetings_kind_check;
alter table public.meetings add constraint meetings_kind_check check (kind in ('board', 'mentor_candidate', 'admin_employer', 'open'));

-- people in a meeting may now be guests, who are not in the profiles table
alter table public.meeting_members drop constraint if exists meeting_members_user_id_fkey;
alter table public.meeting_messages drop constraint if exists meeting_messages_sender_id_fkey;
alter table public.meeting_admissions drop constraint if exists meeting_admissions_user_id_fkey;
alter table public.meeting_hands drop constraint if exists meeting_hands_user_id_fkey;
alter table public.meeting_mutes drop constraint if exists meeting_mutes_user_id_fkey;
alter table public.meeting_transcript_consent drop constraint if exists meeting_transcript_consent_user_id_fkey;
alter table public.meeting_captions drop constraint if exists meeting_captions_speaker_id_fkey;

create table if not exists public.meeting_guests (
  guest_id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  display_name text not null check (length(display_name) between 1 and 60),
  secret_hash text not null,
  created_at timestamptz not null default now()
);
create index if not exists meeting_guests_meeting_idx on public.meeting_guests (meeting_id, created_at);
create table if not exists public.meeting_guest_links (
  meeting_id uuid primary key references public.meetings(meeting_id) on delete cascade,
  token text not null check (length(token) >= 32),
  enabled boolean not null default true,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table public.meeting_guests enable row level security;
alter table public.meeting_guest_links enable row level security;
revoke all on public.meeting_guests, public.meeting_guest_links from public, anon, authenticated, meeting_guest;   -- reached only through the functions below

-- a member (a person with an account, or a guest) must be a real person: an account or a guest of the same meeting
create or replace function public.meeting_members_known_person() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not (exists (select 1 from public.profiles p where p.id = new.user_id) or exists (select 1 from public.meeting_guests g where g.guest_id = new.user_id and g.meeting_id = new.meeting_id)) then
    raise exception 'MEETING_MEMBER_UNKNOWN';
  end if;
  return new;
end $$;
drop trigger if exists meeting_members_known_person_trg on public.meeting_members;
create trigger meeting_members_known_person_trg before insert on public.meeting_members for each row execute function public.meeting_members_known_person();

-- ---------- what a guest may read: the same rows as anyone let into the meeting, and not the notes
drop policy if exists meetings_read on public.meetings;
create policy meetings_read on public.meetings for select to authenticated, meeting_guest using (public.meeting_member(meeting_id));
drop policy if exists meeting_members_read on public.meeting_members;
create policy meeting_members_read on public.meeting_members for select to authenticated, meeting_guest using (public.meeting_member(meeting_id));
drop policy if exists meeting_messages_read on public.meeting_messages;
create policy meeting_messages_read on public.meeting_messages for select to authenticated, meeting_guest using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_admissions_read on public.meeting_admissions;
create policy meeting_admissions_read on public.meeting_admissions for select to authenticated, meeting_guest using (user_id = auth.uid() or public.meeting_admitted(meeting_id));
drop policy if exists meeting_hands_read on public.meeting_hands;
create policy meeting_hands_read on public.meeting_hands for select to authenticated, meeting_guest using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_mutes_read on public.meeting_mutes;
create policy meeting_mutes_read on public.meeting_mutes for select to authenticated, meeting_guest using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_consent_read on public.meeting_transcript_consent;
create policy meeting_consent_read on public.meeting_transcript_consent for select to authenticated, meeting_guest using (user_id = auth.uid() or public.meeting_admitted(meeting_id));
drop policy if exists meeting_captions_read on public.meeting_captions;
create policy meeting_captions_read on public.meeting_captions for select to authenticated, meeting_guest using (expires_at > now() and public.meeting_admitted(meeting_id));
grant select on public.meetings, public.meeting_members, public.meeting_messages, public.meeting_admissions, public.meeting_hands, public.meeting_mutes, public.meeting_transcript_consent, public.meeting_captions to meeting_guest;
do $r$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists meeting_channel_read on realtime.messages';
    execute 'create policy meeting_channel_read on realtime.messages for select to authenticated, meeting_guest using (public.meeting_topic_allowed(realtime.topic()))';
    execute 'drop policy if exists meeting_channel_write on realtime.messages';
    execute 'create policy meeting_channel_write on realtime.messages for insert to authenticated, meeting_guest with check (public.meeting_topic_allowed(realtime.topic()))';
  end if;
end $r$;

-- names of everyone in a meeting, for anyone in it (accounts and guests); no email addresses
create or replace function public.meeting_roster(p_meeting uuid) returns table (user_id uuid, display_name text, member_role text)
language sql stable security definer set search_path = public as $$
  select m.user_id,
         coalesce(g.display_name, nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), nullif(split_part(coalesce(p.email, ''), '@', 1), ''), 'Guest'),
         m.member_role
    from public.meeting_members m
    left join public.meeting_guests g on g.guest_id = m.user_id and g.meeting_id = m.meeting_id
    left join public.profiles p on p.id = m.user_id
   where m.meeting_id = p_meeting and public.meeting_member(p_meeting)
$$;

-- ---------- starting an open meeting (administrators only): now, or at a set time, once or repeating
create or replace function public.meeting_create_open(p_title text, p_starts timestamptz[] default null, p_duration integer default 60, p_timezone text default null,
                                                      p_recurrence text default 'none', p_waiting_room boolean default true) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); first_id uuid; id uuid; st timestamptz; prev timestamptz; i integer := 0; series uuid := gen_random_uuid(); starts timestamptz[] := coalesce(p_starts, '{}');
begin
  if me is null then raise exception 'MEETING_SIGN_IN_REQUIRED'; end if;
  if not public.is_admin() then raise exception 'MEETING_ADMIN_ONLY'; end if;
  if p_title is null or length(btrim(p_title)) = 0 or length(p_title) > 120 then raise exception 'MEETING_TITLE_INVALID'; end if;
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
    insert into public.meetings(kind, title, host_id, waiting_room) values ('open', btrim(p_title), me, coalesce(p_waiting_room, true)) returning meeting_id into id;
    insert into public.meeting_members(meeting_id, user_id, member_role) values (id, me, 'host');
    return id;
  end if;
  foreach st in array starts loop
    i := i + 1;
    insert into public.meetings(kind, title, host_id, waiting_room, starts_at, duration_minutes, timezone, series_id, series_index, recurrence)
      values ('open', btrim(p_title), me, coalesce(p_waiting_room, true), st, p_duration, p_timezone, series, i, p_recurrence) returning meeting_id into id;
    insert into public.meeting_members(meeting_id, user_id, member_role) values (id, me, 'host');
    first_id := coalesce(first_id, id);
  end loop;
  return first_id;
end $$;

-- ---------- the guest link of a meeting (the host reads it, makes it, or switches it off)
create or replace function public.meeting_link_get(p_meeting uuid, p_renew boolean default false) returns table (token text, enabled boolean, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare m public.meetings; l public.meeting_guest_links; tok text;
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  select * into m from public.meetings where meeting_id = p_meeting and status = 'open';
  if not found then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  if m.kind <> 'open' then raise exception 'MEETING_LINK_NOT_ALLOWED'; end if;
  select * into l from public.meeting_guest_links x where x.meeting_id = p_meeting;
  if not found or coalesce(p_renew, false) or not l.enabled or l.expires_at <= now() then
    tok := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    insert into public.meeting_guest_links(meeting_id, token, enabled, created_by, expires_at)
      values (p_meeting, tok, true, auth.uid(), coalesce(m.starts_at + make_interval(mins => coalesce(m.duration_minutes, 60) + 120), now() + interval '24 hours'))
    on conflict (meeting_id) do update set token = excluded.token, enabled = true, created_by = excluded.created_by, created_at = now(), expires_at = excluded.expires_at
    returning * into l;
  end if;
  return query select l.token, l.enabled, l.expires_at;
end $$;
create or replace function public.meeting_link_revoke(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  update public.meeting_guest_links set enabled = false where meeting_id = p_meeting;
end $$;
-- is there a link that works right now (so the host's screen can show "link on" or "link off")
create or replace function public.meeting_link_state(p_meeting uuid) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  return exists (select 1 from public.meeting_guest_links l where l.meeting_id = p_meeting and l.enabled and l.expires_at > now());
end $$;

-- ---------- a guest arrives (called only by the server, after it has looked at the link)
create or replace function public.meeting_guest_join(p_meeting uuid, p_token text, p_name text, p_secret_hash text)
returns table (guest_id uuid, status text, title text)
language plpgsql security definer set search_path = public as $$
declare m public.meetings; l public.meeting_guest_links; nm text := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:][:space:]]+', ' ', 'g')); gid uuid; st text;
begin
  select * into l from public.meeting_guest_links x where x.meeting_id = p_meeting;
  if not found or l.token is distinct from p_token or not l.enabled or l.expires_at <= now() then raise exception 'MEETING_LINK_INVALID'; end if;
  select * into m from public.meetings x where x.meeting_id = p_meeting and x.status = 'open' and x.kind = 'open';
  if not found then raise exception 'MEETING_LINK_INVALID'; end if;
  if length(nm) < 1 or length(nm) > 60 then raise exception 'MEETING_GUEST_NAME_INVALID'; end if;
  if p_secret_hash is null or length(p_secret_hash) < 32 then raise exception 'MEETING_LINK_INVALID'; end if;
  if m.locked then raise exception 'MEETING_LOCKED'; end if;
  if m.starts_at is not null and now() < m.starts_at - interval '15 minutes' then raise exception 'MEETING_NOT_STARTED_YET'; end if;
  if (select count(*) from public.meeting_guests g where g.meeting_id = p_meeting and g.created_at > now() - interval '1 hour') >= 30 then raise exception 'MEETING_GUEST_RATE'; end if;
  if (select count(*) from public.meeting_members mm where mm.meeting_id = p_meeting) >= 12 then raise exception 'MEETING_FULL'; end if;
  insert into public.meeting_guests(meeting_id, display_name, secret_hash) values (p_meeting, nm, p_secret_hash) returning meeting_guests.guest_id into gid;
  insert into public.meeting_members(meeting_id, user_id, member_role) values (p_meeting, gid, 'guest');
  st := case when m.waiting_room then 'waiting' else 'admitted' end;
  insert into public.meeting_admissions(meeting_id, user_id, status, updated_by) values (p_meeting, gid, st, gid);
  return query select gid, st, m.title;
end $$;
-- a guest comes back (a reload, or a pass that has run out): same person, if the secret matches and they were not sent away
create or replace function public.meeting_guest_rejoin(p_meeting uuid, p_guest uuid, p_secret_hash text)
returns table (guest_id uuid, status text, title text, display_name text)
language plpgsql security definer set search_path = public as $$
declare g public.meeting_guests; m public.meetings; a text;
begin
  select * into g from public.meeting_guests x where x.guest_id = p_guest and x.meeting_id = p_meeting;
  if not found or g.secret_hash is distinct from p_secret_hash then raise exception 'MEETING_LINK_INVALID'; end if;
  select * into m from public.meetings x where x.meeting_id = p_meeting and x.status = 'open' and x.kind = 'open';
  if not found then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  select ad.status into a from public.meeting_admissions ad where ad.meeting_id = p_meeting and ad.user_id = p_guest;
  if a in ('removed', 'denied') then raise exception 'MEETING_ENTRY_REFUSED'; end if;
  return query select g.guest_id, coalesce(a, 'waiting'), m.title, g.display_name;
end $$;

-- ---------- who may call what
revoke all on function public.meeting_members_known_person(), public.meeting_roster(uuid), public.meeting_create_open(text, timestamptz[], integer, text, text, boolean), public.meeting_link_get(uuid, boolean),
  public.meeting_link_revoke(uuid), public.meeting_link_state(uuid), public.meeting_guest_join(uuid, text, text, text), public.meeting_guest_rejoin(uuid, uuid, text) from public, anon, authenticated, meeting_guest;
grant execute on function public.meeting_roster(uuid) to authenticated, meeting_guest;
grant execute on function public.meeting_create_open(text, timestamptz[], integer, text, text, boolean), public.meeting_link_get(uuid, boolean), public.meeting_link_revoke(uuid), public.meeting_link_state(uuid) to authenticated;
grant execute on function public.meeting_guest_join(uuid, text, text, text), public.meeting_guest_rejoin(uuid, uuid, text) to service_role;
-- what a guest may do in the meeting they are in (each function checks for itself that they are let in)
grant execute on function public.meeting_member(uuid, uuid), public.meeting_admitted(uuid, uuid), public.meeting_can_join(uuid), public.meeting_topic_allowed(text), public.meeting_request_entry(uuid),
  public.meeting_post_message(uuid, text), public.meeting_raise_hand(uuid), public.meeting_lower_hand(uuid, uuid), public.meeting_unmute_self(uuid), public.meeting_add_caption(uuid, text),
  public.meeting_set_my_consent(uuid, boolean) to meeting_guest;
notify pgrst, 'reload schema';

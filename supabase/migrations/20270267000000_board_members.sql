-- A board flag: a person can be on the board without being an administrator. Only administrators (today: three people) add or remove board members.
-- Board members can start and join board meetings and use the Board forum; they gain nothing else (no administrator screens, no employer meetings, no guest links).
-- A separate list (not a column on the profile) so no profile edit, by anyone, can add a person to the board.
create table if not exists public.board_members (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  added_by uuid references public.profiles(id) on delete set null,
  added_at timestamptz not null default now()
);
alter table public.board_members enable row level security;       -- no policy: read and written only through the functions below
revoke all on public.board_members from public, anon, authenticated;

create or replace function public.is_board() returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_active and (p.role = 'admin' or exists (select 1 from public.board_members b where b.user_id = p.id)));
$$;
-- the screen asks whether to show the board features
create or replace function public.am_i_board() returns boolean language sql stable security definer set search_path = public as $$ select public.is_board(); $$;

-- administrators: who is on the board (administrators are always on it and are not listed here)
create or replace function public.board_member_list() returns table (user_id uuid, label text, email text, role text, added_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'BOARD_ADMIN_ONLY'; end if;
  return query select b.user_id, coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email), p.email, p.role::text, b.added_at
    from public.board_members b join public.profiles p on p.id = b.user_id order by b.added_at;
end $$;

-- administrators add a person by the email address of their account (any active account; they must already have signed up)
create or replace function public.board_member_add(p_email text) returns uuid
language plpgsql security definer set search_path = public as $$
declare pid uuid; e text := lower(btrim(coalesce(p_email, '')));
begin
  if not public.is_admin() then raise exception 'BOARD_ADMIN_ONLY'; end if;
  if e = '' or length(e) > 254 then raise exception 'BOARD_EMAIL_INVALID'; end if;
  select id into pid from public.profiles where lower(email) = e and is_active;
  if pid is null then raise exception 'BOARD_PERSON_NOT_FOUND'; end if;
  insert into public.board_members(user_id, added_by) values (pid, auth.uid()) on conflict (user_id) do nothing;
  return pid;
end $$;

create or replace function public.board_member_remove(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'BOARD_ADMIN_ONLY'; end if;
  delete from public.board_members where user_id = p_user;
  -- their seat in a board meeting that has not happened yet goes with the board seat (a meeting already held stays as it was)
  delete from public.meeting_members mm using public.meetings m
   where mm.user_id = p_user and mm.meeting_id = m.meeting_id and m.kind = 'board' and m.status <> 'ended' and mm.member_role <> 'host'
     and not exists (select 1 from public.profiles p where p.id = p_user and p.role = 'admin');
end $$;

-- the names of board people, for a board member (so the forum can show who wrote a post without opening the profiles table)
create or replace function public.board_roster() returns table (user_id uuid, label text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_board() then raise exception 'FORUM_ADMIN_ONLY'; end if;
  return query select p.id, coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email)
    from public.profiles p where p.role = 'admin' or exists (select 1 from public.board_members b where b.user_id = p.id);
end $$;

revoke all on function public.is_board(), public.am_i_board(), public.board_member_list(), public.board_member_add(text), public.board_member_remove(uuid), public.board_roster() from public, anon;
grant execute on function public.is_board(), public.am_i_board(), public.board_member_list(), public.board_member_add(text), public.board_member_remove(uuid), public.board_roster() to authenticated;

-- board meetings: a board member (or administrator) may start one; the list of people to invite is the board
create or replace function public.meeting_invitable(p_kind text) returns table (user_id uuid, label text, role text)
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then return; end if;
  if p_kind = 'board' and public.is_board() then
    return query select p.id, coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email), p.role::text from public.profiles p where (p.role = 'admin' or exists (select 1 from public.board_members b where b.user_id = p.id)) and p.is_active and p.id <> me order by 2;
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
  if cardinality(inv) > 11 then raise exception 'MEETING_TOO_MANY_PEOPLE'; end if;
  if p_kind = 'mentor_candidate' and cardinality(inv) <> 1 then raise exception 'MEETING_MENTOR_CANDIDATE_IS_ONE_TO_ONE'; end if;
  for u in select unnest(inv) loop
    if not exists (select 1 from public.meeting_invitable(p_kind) i where i.user_id = u) then raise exception 'MEETING_INVITEE_NOT_ALLOWED'; end if;
  end loop;
  if p_kind = 'admin_employer' and not public.is_admin() then raise exception 'MEETING_ADMIN_ONLY'; end if;
  if p_kind = 'board' and not public.is_board() then raise exception 'MEETING_ADMIN_ONLY'; end if;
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
revoke all on function public.meeting_create(text, text, uuid[], timestamptz[], integer, text, text, boolean) from public, anon;
grant execute on function public.meeting_create(text, text, uuid[], timestamptz[], integer, text, text, boolean) to authenticated;

create or replace function public.board_forum_delete(p_post bigint) returns void
language plpgsql security definer set search_path = public as $$
declare p public.board_forum_posts;
begin
  if auth.uid() is null or not public.is_board() then raise exception 'FORUM_ADMIN_ONLY'; end if;
  select * into p from public.board_forum_posts where post_id = p_post;
  if not found then return; end if;
  if p.author_id is distinct from auth.uid() and p.kind <> 'meeting_summary' then raise exception 'FORUM_AUTHOR_ONLY'; end if;
  delete from public.board_forum_posts where post_id = p_post;
end $$;

create or replace function public.board_forum_post(p_channel text, p_body text, p_parent bigint default null, p_title text default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare ch uuid; b text := btrim(coalesce(p_body, '')); par public.board_forum_posts; pid bigint;
begin
  if auth.uid() is null or not public.is_board() then raise exception 'FORUM_ADMIN_ONLY'; end if;
  select channel_id into ch from public.board_forum_channels where slug = p_channel;
  if ch is null then raise exception 'FORUM_CHANNEL_UNKNOWN'; end if;
  if length(b) = 0 or length(b) > 8000 then raise exception 'FORUM_POST_INVALID'; end if;
  if p_title is not null and length(btrim(p_title)) > 200 then raise exception 'FORUM_POST_INVALID'; end if;
  if p_parent is not null then
    select * into par from public.board_forum_posts where post_id = p_parent;
    if not found or par.channel_id <> ch or par.parent_id is not null then raise exception 'FORUM_REPLY_INVALID'; end if;
  end if;
  insert into public.board_forum_posts(channel_id, parent_id, author_id, body, title) values (ch, p_parent, auth.uid(), b, nullif(btrim(coalesce(p_title, '')), '')) returning post_id into pid;
  return pid;
end $$;

-- the Board forum: for the board
drop policy if exists board_forum_channels_read on public.board_forum_channels;
create policy board_forum_channels_read on public.board_forum_channels for select to authenticated using (public.is_board());
drop policy if exists board_forum_posts_read on public.board_forum_posts;
create policy board_forum_posts_read on public.board_forum_posts for select to authenticated using (public.is_board());

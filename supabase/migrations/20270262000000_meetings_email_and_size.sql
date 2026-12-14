-- Phase 2 additions: a log of the emails the app sends (so they can be limited and audited), bigger meetings (up to twelve people), and finding a person to invite by email address.
create table if not exists public.app_email_log (
  id bigint generated always as identity primary key,
  sent_at timestamptz not null default now(),
  sent_by uuid references public.profiles(id) on delete set null,
  kind text not null,
  to_email text not null,
  meeting_id uuid references public.meetings(meeting_id) on delete set null,
  status text not null check (status in ('sent', 'failed')),
  error text
);
create index if not exists app_email_log_sender_idx on public.app_email_log (sent_by, sent_at desc);
create index if not exists app_email_log_meeting_idx on public.app_email_log (meeting_id, sent_at desc);
alter table public.app_email_log enable row level security;       -- no policy: only the server (service key) reads or writes it
revoke all on public.app_email_log from public, anon, authenticated;

-- up to twelve people in one call (the host and eleven others)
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
revoke all on function public.meeting_create(text, text, uuid[], timestamptz[], integer, text, text, boolean) from public, anon;
grant execute on function public.meeting_create(text, text, uuid[], timestamptz[], integer, text, text, boolean) to authenticated;

-- find a person by email among those this person may invite to this kind of meeting (the same rule as the list; it reveals no one the list would not)
create or replace function public.meeting_find_invitee(p_kind text, p_email text) returns table (user_id uuid, label text, role text)
language sql stable security definer set search_path = public as $$
  select i.user_id, i.label, i.role from public.meeting_invitable(p_kind) i join public.profiles p on p.id = i.user_id
  where p_email is not null and length(btrim(p_email)) between 3 and 254 and lower(p.email) = lower(btrim(p_email)) limit 1
$$;
revoke all on function public.meeting_find_invitee(text, text) from public, anon;
grant execute on function public.meeting_find_invitee(text, text) to authenticated;

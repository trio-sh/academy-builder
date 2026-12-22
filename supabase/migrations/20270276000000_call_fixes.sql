-- Fixes after the first real calls (Dec 16): (1) the wrap-up says why a step failed; (2) the host can reopen a meeting they ended by mistake; (3) the board list never offers test accounts;
-- (4) anyone can be invited by any email address, with a personal link and no account (open, board and employer meetings); (5) the outline of the minutes can be changed by an administrator.

-- ---------- 1. the wrap-up keeps the reason a step failed (so a failed email is seen and retried, not mistaken for "nobody to email")
alter table public.meetings add column if not exists wrapup_error text;
create or replace function public.meeting_wrapup_note(p_meeting uuid, p_error text) returns void
language sql security definer set search_path = public as $$ update public.meetings set wrapup_error = nullif(left(coalesce(p_error, ''), 300), '') where meeting_id = p_meeting $$;
revoke all on function public.meeting_wrapup_note(uuid, text) from public, anon, authenticated;
grant execute on function public.meeting_wrapup_note(uuid, text) to service_role;

-- ---------- 2. reopen: the host of a meeting that ended in the last 24 hours (not cancelled) whose notes have not been made or sent
create or replace function public.meeting_reopen(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m public.meetings;
begin
  select * into m from public.meetings where meeting_id = p_meeting and host_id = auth.uid();
  if not found then raise exception 'MEETING_HOST_ONLY'; end if;
  if m.status <> 'ended' or m.cancelled_at is not null then raise exception 'MEETING_NOT_ENDED'; end if;
  if m.ended_at is null or m.ended_at < now() - interval '24 hours' then raise exception 'MEETING_TOO_OLD_TO_REOPEN'; end if;
  if m.wrapup_status in ('working', 'done') then raise exception 'MEETING_ALREADY_WRAPPED_UP'; end if;
  update public.meetings set status = 'open', ended_at = null, wrapup_status = null, wrapup_tries = 0, wrapup_at = null, wrapup_error = null where meeting_id = p_meeting;
end $$;
revoke all on function public.meeting_reopen(uuid) from public, anon;
grant execute on function public.meeting_reopen(uuid) to authenticated;

-- ---------- 3. the board list does not offer addresses that can only be test accounts (".test" can never be a real person's address)
create or replace function public.meeting_invitable(p_kind text) returns table (user_id uuid, label text, role text)
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then return; end if;
  if p_kind = 'board' and public.is_board() then
    return query select p.id, coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email), p.role::text from public.profiles p where (p.role = 'admin' or exists (select 1 from public.board_members b where b.user_id = p.id)) and p.is_active and p.email !~* '\.test$' and p.id <> me order by 2;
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

-- ---------- 4. invite anyone by email address: a personal link, no account needed
alter table public.meeting_guests add column if not exists email text;
create table if not exists public.meeting_guest_invites (
  invite_id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  email text not null check (email = lower(email) and length(email) between 5 and 254 and email ~ '^[^[:space:]@<>",;]+@[^[:space:]@<>",;]+\.[^[:space:]@<>",;]{2,}$'),
  name text check (name is null or length(btrim(name)) between 1 and 60),
  token text not null unique check (length(token) >= 32),
  invited_by uuid not null,
  created_at timestamptz not null default now(),
  emailed_at timestamptz,
  joined_at timestamptz,
  unique (meeting_id, email)
);
alter table public.meeting_guest_invites enable row level security;
revoke all on public.meeting_guest_invites from public, anon, authenticated, meeting_guest;       -- reached only through the functions below, and by the server

create or replace function public.meeting_invite_guests(p_meeting uuid, p_people jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare m public.meetings; p jsonb; e text; nm text; n integer := 0; room integer;
begin
  select * into m from public.meetings where meeting_id = p_meeting and host_id = auth.uid();
  if not found then raise exception 'MEETING_HOST_ONLY'; end if;
  if m.status <> 'open' then raise exception 'MEETING_ALREADY_ENDED'; end if;
  if m.kind not in ('open', 'board', 'admin_employer') then raise exception 'MEETING_INVITE_NOT_ALLOWED'; end if;
  if p_people is null or jsonb_typeof(p_people) <> 'array' or jsonb_array_length(p_people) < 1 or jsonb_array_length(p_people) > 10 then raise exception 'MEETING_INVITE_LIST_INVALID'; end if;
  for p in select * from jsonb_array_elements(p_people) loop
    e := lower(btrim(coalesce(p ->> 'email', ''))); nm := nullif(btrim(regexp_replace(coalesce(p ->> 'name', ''), '[[:cntrl:]]+', ' ', 'g')), '');
    if e !~ '^[^[:space:]@<>",;]+@[^[:space:]@<>",;]+\.[^[:space:]@<>",;]{2,}$' or length(e) > 254 then raise exception 'MEETING_INVITE_EMAIL_INVALID'; end if;
    if nm is not null and length(nm) > 60 then raise exception 'MEETING_INVITE_LIST_INVALID'; end if;
    select 12 - (select count(*) from public.meeting_members where meeting_id = p_meeting) - (select count(*) from public.meeting_guest_invites i where i.meeting_id = p_meeting and i.joined_at is null and i.email <> e) into room;
    if room < 1 then raise exception 'MEETING_FULL'; end if;
    insert into public.meeting_guest_invites(meeting_id, email, name, token, invited_by) values (p_meeting, e, nm, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), auth.uid())
      on conflict (meeting_id, email) do update set name = coalesce(excluded.name, public.meeting_guest_invites.name);
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.meeting_invite_guest_list(p_meeting uuid) returns table (email text, name text, emailed_at timestamptz, joined_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.email, i.name, i.emailed_at, i.joined_at from public.meeting_guest_invites i where i.meeting_id = p_meeting and exists (select 1 from public.meetings m where m.meeting_id = p_meeting and m.host_id = auth.uid()) order by i.created_at
$$;
create or replace function public.meeting_invite_guest_remove(p_meeting uuid, p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = auth.uid()) then raise exception 'MEETING_HOST_ONLY'; end if;
  delete from public.meeting_guest_invites where meeting_id = p_meeting and email = lower(btrim(p_email)) and joined_at is null;
end $$;
revoke all on function public.meeting_invite_guests(uuid, jsonb), public.meeting_invite_guest_list(uuid), public.meeting_invite_guest_remove(uuid, text) from public, anon, meeting_guest;
grant execute on function public.meeting_invite_guests(uuid, jsonb), public.meeting_invite_guest_list(uuid), public.meeting_invite_guest_remove(uuid, text) to authenticated;

create or replace function public.meeting_guest_join(p_meeting uuid, p_token text, p_name text, p_secret_hash text)
returns table (guest_id uuid, status text, title text)
language plpgsql security definer set search_path = public as $$
declare m public.meetings; l public.meeting_guest_links; inv public.meeting_guest_invites; personal boolean := false; nm text := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:][:space:]]+', ' ', 'g')); gid uuid; st text;
begin
  -- a personal invitation (one person, by email address) or the meeting's shared guest link
  select * into inv from public.meeting_guest_invites i where i.meeting_id = p_meeting and i.token = p_token;
  if found then personal := true;
  else
    select * into l from public.meeting_guest_links x where x.meeting_id = p_meeting;
    if not found or l.token is distinct from p_token or not l.enabled or l.expires_at <= now() then raise exception 'MEETING_LINK_INVALID'; end if;
  end if;
  select * into m from public.meetings x where x.meeting_id = p_meeting and x.status = 'open' and (x.kind = 'open' or (personal and x.kind in ('board', 'admin_employer')));
  if not found then raise exception 'MEETING_LINK_INVALID'; end if;
  if personal and length(nm) < 1 then nm := btrim(coalesce(inv.name, '')); end if;
  if length(nm) < 1 or length(nm) > 60 then raise exception 'MEETING_GUEST_NAME_INVALID'; end if;
  if p_secret_hash is null or length(p_secret_hash) < 32 then raise exception 'MEETING_LINK_INVALID'; end if;
  if m.locked then raise exception 'MEETING_LOCKED'; end if;
  if m.starts_at is not null and now() < m.starts_at - interval '15 minutes' then raise exception 'MEETING_NOT_STARTED_YET'; end if;
  if (select count(*) from public.meeting_guests g where g.meeting_id = p_meeting and g.created_at > now() - interval '1 hour') >= 30 then raise exception 'MEETING_GUEST_RATE'; end if;
  if (select count(*) from public.meeting_members mm where mm.meeting_id = p_meeting) >= 12 then raise exception 'MEETING_FULL'; end if;
  insert into public.meeting_guests(meeting_id, display_name, secret_hash, email) values (p_meeting, nm, p_secret_hash, case when personal then inv.email end) returning meeting_guests.guest_id into gid;
  if personal then update public.meeting_guest_invites set joined_at = coalesce(joined_at, now()) where invite_id = inv.invite_id; end if;
  insert into public.meeting_members(meeting_id, user_id, member_role) values (p_meeting, gid, 'guest');
  st := case when m.waiting_room and not personal then 'waiting' else 'admitted' end;          -- the host invited this person by name: they are let in
  insert into public.meeting_admissions(meeting_id, user_id, status, updated_by) values (p_meeting, gid, st, gid);
  return query select gid, st, m.title;
end $$;
create or replace function public.meeting_guest_rejoin(p_meeting uuid, p_guest uuid, p_secret_hash text)
returns table (guest_id uuid, status text, title text, display_name text)
language plpgsql security definer set search_path = public as $$
declare g public.meeting_guests; m public.meetings; a text;
begin
  select * into g from public.meeting_guests x where x.guest_id = p_guest and x.meeting_id = p_meeting;
  if not found or g.secret_hash is distinct from p_secret_hash then raise exception 'MEETING_LINK_INVALID'; end if;
  select * into m from public.meetings x where x.meeting_id = p_meeting and x.status = 'open' and x.kind in ('open', 'board', 'admin_employer');
  if not found then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  select ad.status into a from public.meeting_admissions ad where ad.meeting_id = p_meeting and ad.user_id = p_guest;
  if a in ('removed', 'denied') then raise exception 'MEETING_ENTRY_REFUSED'; end if;
  return query select g.guest_id, coalesce(a, 'waiting'), m.title, g.display_name;
end $$;

-- ---------- 5. the outline of the minutes: an administrator sets the sections (title and a line of guidance) for all meetings or for one kind; no entry means the standard outline
create table if not exists public.minutes_templates (
  scope text primary key check (scope in ('default', 'board', 'admin_employer', 'mentor_candidate', 'open')),
  sections jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.minutes_templates enable row level security;
revoke all on public.minutes_templates from public, anon, authenticated, meeting_guest;
create or replace function public.minutes_template_ok(p_sections jsonb) returns boolean
language plpgsql immutable as $$
declare s jsonb; t text; g text; seen text[] := '{}';
begin
  if p_sections is null or jsonb_typeof(p_sections) <> 'array' or jsonb_array_length(p_sections) < 2 or jsonb_array_length(p_sections) > 12 then return false; end if;
  for s in select * from jsonb_array_elements(p_sections) loop
    if jsonb_typeof(s) <> 'object' then return false; end if;
    t := btrim(coalesce(s ->> 'title', '')); g := btrim(coalesce(s ->> 'guidance', ''));
    if length(t) < 1 or length(t) > 60 or t ~ '[[:cntrl:]]' or length(g) > 200 or g ~ '[[:cntrl:]]' then return false; end if;
    if lower(t) in ('in attendance', 'polls') or lower(t) = any (seen) then return false; end if;        -- the system writes those two itself; titles are different from each other
    seen := seen || lower(t);
  end loop;
  return true;
end $$;
create or replace function public.minutes_template_get(p_scope text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'MINUTES_ADMIN_ONLY'; end if;
  return (select sections from public.minutes_templates where scope = p_scope);        -- null: the standard outline
end $$;
create or replace function public.minutes_template_save(p_scope text, p_sections jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'MINUTES_ADMIN_ONLY'; end if;
  if p_scope not in ('default', 'board', 'admin_employer', 'mentor_candidate', 'open') then raise exception 'MINUTES_SCOPE_INVALID'; end if;
  if not public.minutes_template_ok(p_sections) then raise exception 'MINUTES_SECTIONS_INVALID'; end if;
  insert into public.minutes_templates(scope, sections, updated_by) values (p_scope, p_sections, auth.uid())
    on conflict (scope) do update set sections = excluded.sections, updated_by = excluded.updated_by, updated_at = now();
end $$;
create or replace function public.minutes_template_reset(p_scope text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'MINUTES_ADMIN_ONLY'; end if;
  delete from public.minutes_templates where scope = p_scope;
end $$;
revoke all on function public.minutes_template_ok(jsonb), public.minutes_template_get(text), public.minutes_template_save(text, jsonb), public.minutes_template_reset(text) from public, anon, meeting_guest;
grant execute on function public.minutes_template_get(text), public.minutes_template_save(text, jsonb), public.minutes_template_reset(text) to authenticated;
notify pgrst, 'reload schema';

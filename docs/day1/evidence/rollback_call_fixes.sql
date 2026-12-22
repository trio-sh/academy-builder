-- Rollback of 20270276000000_call_fixes.sql: restores the previous guest join/rejoin and board list, removes reopen, the wrap-up note, personal invitations (and their links) and the minutes outlines.
-- Invitations already sent stop working; outlines and notes are lost.
begin;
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
drop function if exists public.meeting_invite_guests(uuid, jsonb);
drop function if exists public.meeting_invite_guest_list(uuid);
drop function if exists public.meeting_invite_guest_remove(uuid, text);
drop table if exists public.meeting_guest_invites;
alter table public.meeting_guests drop column if exists email;
drop function if exists public.meeting_reopen(uuid);
drop function if exists public.meeting_wrapup_note(uuid, text);
alter table public.meetings drop column if exists wrapup_error;
drop function if exists public.minutes_template_get(text);
drop function if exists public.minutes_template_save(text, jsonb);
drop function if exists public.minutes_template_reset(text);
drop function if exists public.minutes_template_ok(jsonb);
drop table if exists public.minutes_templates;
commit;

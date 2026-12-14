-- Rollback for 20270261000000_meetings_phase2.sql: back to the phase 1 rules (membership alone lets a person in; no host controls, hands or scheduling).
do $rt$
declare t text;
begin
  foreach t in array array['meeting_admissions', 'meeting_hands', 'meeting_mutes'] loop
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime drop table public.%I', t);
    end if;
  end loop;
end $rt$;
drop function if exists public.meeting_create(text, text, uuid[], timestamptz[], integer, text, text, boolean);
drop function if exists public.meeting_unmute_self(uuid);
drop function if exists public.meeting_mute_all(uuid);
drop function if exists public.meeting_mute(uuid, uuid);
drop function if exists public.meeting_lower_hand(uuid, uuid);
drop function if exists public.meeting_raise_hand(uuid);
drop function if exists public.meeting_set_waiting_room(uuid, boolean);
drop function if exists public.meeting_set_locked(uuid, boolean);
drop function if exists public.meeting_remove(uuid, uuid);
drop function if exists public.meeting_deny(uuid, uuid);
drop function if exists public.meeting_admit(uuid, uuid);
drop function if exists public.meeting_request_entry(uuid);
-- the phase 1 rules, as they were
drop policy if exists meeting_messages_read on public.meeting_messages;
drop table if exists public.meeting_mutes;
drop table if exists public.meeting_hands;
drop table if exists public.meeting_admissions;
create or replace function public.meeting_can_join(p_meeting uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.meeting_member(p_meeting) and exists (select 1 from public.meetings x where x.meeting_id = p_meeting and x.status = 'open')
$$;
create policy meeting_messages_read on public.meeting_messages for select to authenticated using (public.meeting_member(meeting_id));
drop function if exists public.meeting_admitted(uuid, uuid);
drop function if exists public.meeting_is_host(uuid, uuid);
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
  for u in select unnest(inv) loop
    if not exists (select 1 from public.meeting_invitable(p_kind) i where i.user_id = u) then raise exception 'MEETING_INVITEE_NOT_ALLOWED'; end if;
  end loop;
  if p_kind in ('board', 'admin_employer') and not public.is_admin() then raise exception 'MEETING_ADMIN_ONLY'; end if;
  insert into public.meetings(kind, title, host_id) values (p_kind, btrim(p_title), me) returning meeting_id into id;
  insert into public.meeting_members(meeting_id, user_id, member_role) values (id, me, 'host');
  insert into public.meeting_members(meeting_id, user_id, member_role) select id, x, 'guest' from unnest(inv) x;
  return id;
end $$;
revoke all on function public.meeting_create(text, text, uuid[]) from public, anon;
grant execute on function public.meeting_create(text, text, uuid[]) to authenticated;
alter table public.meetings drop column if exists recurrence, drop column if exists series_index, drop column if exists series_id, drop column if exists timezone,
  drop column if exists duration_minutes, drop column if exists starts_at, drop column if exists waiting_room, drop column if exists locked;

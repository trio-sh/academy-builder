-- Rollback for 20270265000000_meetings_guest_links.sql: no guest links; only people with accounts in meetings. Open meetings and everything guests made (their rows, messages, hands) are deleted first.
delete from public.meetings where kind = 'open';
delete from public.meeting_members where user_id not in (select id from public.profiles);
delete from public.meeting_admissions where user_id not in (select id from public.profiles);
delete from public.meeting_hands where user_id not in (select id from public.profiles);
delete from public.meeting_mutes where user_id not in (select id from public.profiles);
delete from public.meeting_transcript_consent where user_id not in (select id from public.profiles);
delete from public.meeting_messages where sender_id not in (select id from public.profiles);
update public.meeting_captions set speaker_id = null where speaker_id is not null and speaker_id not in (select id from public.profiles);
drop trigger if exists meeting_members_known_person_trg on public.meeting_members;
drop function if exists public.meeting_guest_rejoin(uuid, uuid, text);
drop function if exists public.meeting_guest_join(uuid, text, text, text);
drop function if exists public.meeting_link_state(uuid);
drop function if exists public.meeting_link_revoke(uuid);
drop function if exists public.meeting_link_get(uuid, boolean);
drop function if exists public.meeting_create_open(text, timestamptz[], integer, text, text, boolean);
drop function if exists public.meeting_roster(uuid);
drop function if exists public.meeting_members_known_person();
drop table if exists public.meeting_guest_links;
drop table if exists public.meeting_guests;
-- the rules as they were: accounts only
drop policy if exists meetings_read on public.meetings;
create policy meetings_read on public.meetings for select to authenticated using (public.meeting_member(meeting_id));
drop policy if exists meeting_members_read on public.meeting_members;
create policy meeting_members_read on public.meeting_members for select to authenticated using (public.meeting_member(meeting_id));
drop policy if exists meeting_messages_read on public.meeting_messages;
create policy meeting_messages_read on public.meeting_messages for select to authenticated using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_admissions_read on public.meeting_admissions;
create policy meeting_admissions_read on public.meeting_admissions for select to authenticated using (user_id = auth.uid() or public.meeting_admitted(meeting_id));
drop policy if exists meeting_hands_read on public.meeting_hands;
create policy meeting_hands_read on public.meeting_hands for select to authenticated using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_mutes_read on public.meeting_mutes;
create policy meeting_mutes_read on public.meeting_mutes for select to authenticated using (public.meeting_admitted(meeting_id));
drop policy if exists meeting_consent_read on public.meeting_transcript_consent;
create policy meeting_consent_read on public.meeting_transcript_consent for select to authenticated using (user_id = auth.uid() or public.meeting_admitted(meeting_id));
drop policy if exists meeting_captions_read on public.meeting_captions;
create policy meeting_captions_read on public.meeting_captions for select to authenticated using (expires_at > now() and public.meeting_admitted(meeting_id));
do $r$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists meeting_channel_read on realtime.messages';
    execute 'create policy meeting_channel_read on realtime.messages for select to authenticated using (public.meeting_topic_allowed(realtime.topic()))';
    execute 'drop policy if exists meeting_channel_write on realtime.messages';
    execute 'create policy meeting_channel_write on realtime.messages for insert to authenticated with check (public.meeting_topic_allowed(realtime.topic()))';
    execute 'revoke all on realtime.messages from meeting_guest';
    execute 'revoke usage on schema realtime from meeting_guest';
  end if;
end $r$;
alter table public.meetings drop constraint if exists meetings_kind_check;
alter table public.meetings add constraint meetings_kind_check check (kind in ('board', 'mentor_candidate', 'admin_employer'));
alter table public.meeting_members add constraint meeting_members_user_id_fkey foreign key (user_id) references public.profiles(id);
alter table public.meeting_messages add constraint meeting_messages_sender_id_fkey foreign key (sender_id) references public.profiles(id);
alter table public.meeting_admissions add constraint meeting_admissions_user_id_fkey foreign key (user_id) references public.profiles(id);
alter table public.meeting_hands add constraint meeting_hands_user_id_fkey foreign key (user_id) references public.profiles(id);
alter table public.meeting_mutes add constraint meeting_mutes_user_id_fkey foreign key (user_id) references public.profiles(id);
alter table public.meeting_transcript_consent add constraint meeting_transcript_consent_user_id_fkey foreign key (user_id) references public.profiles(id) on delete cascade;
alter table public.meeting_captions add constraint meeting_captions_speaker_id_fkey foreign key (speaker_id) references public.profiles(id) on delete set null;
revoke all on all tables in schema public from meeting_guest;
revoke all on all functions in schema public from meeting_guest;
revoke usage on schema public from meeting_guest;
do $r$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticator') then revoke meeting_guest from authenticator; end if;
end $r$;
drop role if exists meeting_guest;
notify pgrst, 'reload schema';

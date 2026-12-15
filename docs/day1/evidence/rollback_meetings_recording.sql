-- Rollback for 20270266000000_meetings_recording.sql: no recording. Recordings made so far are deleted from the database; the files in the bucket must be emptied first (Storage page or API) because files cannot be deleted by SQL.
do $rt$
declare t text;
begin
  foreach t in array array['meeting_recordings', 'meeting_recording_consent'] loop
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then execute format('alter publication supabase_realtime drop table public.%I', t); end if;
  end loop;
end $rt$;
drop policy if exists meeting_recordings_add on storage.objects;
drop policy if exists meeting_recordings_view on storage.objects;
drop policy if exists meeting_recordings_remove on storage.objects;
delete from storage.buckets where id = 'meeting-recordings' and not exists (select 1 from storage.objects where bucket_id = 'meeting-recordings');
create or replace function public.meeting_delete(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = auth.uid()) then raise exception 'MEETING_HOST_ONLY'; end if;
  if exists (select 1 from public.meetings where meeting_id = p_meeting and status = 'open') then raise exception 'MEETING_END_IT_FIRST'; end if;
  delete from public.meetings where meeting_id = p_meeting;
end $$;
drop function if exists public.meeting_recording_may_remove(text);
drop function if exists public.meeting_recording_may_read(text);
drop function if exists public.meeting_recording_may_add(text);
drop function if exists public.meeting_recording_object(text);
drop function if exists public.meeting_recording_forget(uuid);
drop function if exists public.meeting_recording_expired(integer);
drop function if exists public.meeting_recording_sweep();
drop function if exists public.meeting_recording_delete(uuid);
drop function if exists public.meeting_recording_stop(uuid);
drop function if exists public.meeting_recording_part(uuid, integer, bigint, integer);
drop function if exists public.meeting_recording_start(uuid);
drop function if exists public.meeting_set_recording_consent(uuid, boolean);
drop function if exists public.meeting_recording_consented(uuid);
drop table if exists public.meeting_recording_parts;
drop table if exists public.meeting_recordings;
drop table if exists public.meeting_recording_consent;
alter table public.meetings drop column if exists recording_id, drop column if exists recording;
notify pgrst, 'reload schema';

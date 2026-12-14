-- Rollback for 20270263000000_meetings_transcripts.sql: no captions, transcripts or notes (anything already taken down is deleted).
do $rt$
declare t text;
begin
  foreach t in array array['meeting_captions', 'meeting_transcript_consent', 'meeting_notes'] loop
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime drop table public.%I', t);
    end if;
  end loop;
end $rt$;
drop function if exists public.meeting_purge_expired();
drop function if exists public.meeting_delete_transcript(uuid);
drop function if exists public.meeting_add_caption(uuid, text);
drop function if exists public.meeting_set_my_consent(uuid, boolean);
drop function if exists public.meeting_set_transcription(uuid, boolean);
drop table if exists public.meeting_notes;
drop table if exists public.meeting_captions;
drop table if exists public.meeting_transcript_consent;
drop function if exists public.meeting_may_caption(uuid, uuid);
drop function if exists public.meeting_transcript_active(uuid);
alter table public.meetings drop column if exists transcript_cleared_at;
alter table public.meetings drop column if exists transcribe;

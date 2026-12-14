-- Rollback for 20270259000000_meetings.sql: removes the meetings tables, functions and realtime channel policies.
do $rt$ begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists meeting_channel_write on realtime.messages';
    execute 'drop policy if exists meeting_channel_read on realtime.messages';
  end if;
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meeting_messages') then
    execute 'alter publication supabase_realtime drop table public.meeting_messages';
  end if;
end $rt$;
drop table if exists public.meeting_messages;
drop table if exists public.meeting_members;
drop table if exists public.meetings;
drop function if exists public.meeting_post_message(uuid, text);
drop function if exists public.meeting_delete(uuid);
drop function if exists public.meeting_end(uuid);
drop function if exists public.meeting_create(text, text, uuid[]);
drop function if exists public.meeting_invitable(text);
drop function if exists public.meeting_topic_allowed(text);
drop function if exists public.meeting_can_join(uuid);
drop function if exists public.meeting_member(uuid, uuid);

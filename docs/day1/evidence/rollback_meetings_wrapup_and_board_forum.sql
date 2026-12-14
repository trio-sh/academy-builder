-- Rollback for 20270264000000_meetings_wrapup_and_board_forum.sql: no automatic wrap-up, no Board forum (its posts are deleted), meetings start with the transcript off again.
do $rt$
begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'board_forum_posts') then alter publication supabase_realtime drop table public.board_forum_posts; end if;
end $rt$;
drop trigger if exists meetings_mark_wrapup_trg on public.meetings;
drop trigger if exists meetings_default_transcript_trg on public.meetings;
drop function if exists public.meetings_mark_wrapup();
drop function if exists public.meetings_default_transcript();
drop function if exists public.meeting_wrapup_finish(uuid, text, boolean, boolean);
drop function if exists public.meeting_wrapup_claim(integer, uuid);
drop function if exists public.board_forum_delete(bigint);
drop function if exists public.board_forum_post(text, text, bigint, text);
drop table if exists public.board_forum_posts;
drop table if exists public.board_forum_channels;
alter table public.meetings drop column if exists wrapup_posted_at, drop column if exists wrapup_emailed_at, drop column if exists wrapup_tries, drop column if exists wrapup_at, drop column if exists wrapup_status;

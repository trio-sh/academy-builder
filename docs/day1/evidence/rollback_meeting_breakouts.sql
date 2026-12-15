-- Rollback of 20270272000000_meeting_breakouts.sql (breakout rooms and their assignments are lost; a meeting in progress simply has no rooms).
begin;
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meeting_breakouts') then alter publication supabase_realtime drop table public.meeting_breakouts; end if;
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meeting_breakout_assignments') then alter publication supabase_realtime drop table public.meeting_breakout_assignments; end if;
  end if;
end $$;
drop function if exists public.meeting_breakout_start(uuid, text[], jsonb, integer, boolean);
drop function if exists public.meeting_breakout_move(uuid, uuid, integer);
drop function if exists public.meeting_breakout_choose(uuid, integer);
drop function if exists public.meeting_breakout_close(uuid);
drop function if exists public.meeting_breakout_expire(uuid);
drop table if exists public.meeting_breakout_assignments;
drop table if exists public.meeting_breakouts;
commit;

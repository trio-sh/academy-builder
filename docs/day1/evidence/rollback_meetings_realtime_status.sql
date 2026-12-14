-- Rollback for 20270260000000_meetings_realtime_status.sql: stops sending meeting status changes through realtime (a member's open call then learns the meeting ended only when it reloads).
do $rt$ begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meetings') then
    execute 'alter publication supabase_realtime drop table public.meetings';
  end if;
end $rt$;

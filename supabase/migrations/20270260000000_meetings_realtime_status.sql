-- Meetings: tell every member's open call the moment the host ends it. The status change on `meetings` is sent through realtime like the chat is; who receives it is still decided by the table's
-- row rule (only members see a meeting), so a stranger hears nothing. Where there is no realtime publication (a plain throwaway database) this does nothing.
-- Rollback: docs/day1/evidence/rollback_meetings_realtime_status.sql.
do $rt$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meetings') then
    execute 'alter publication supabase_realtime add table public.meetings';
  end if;
end $rt$;

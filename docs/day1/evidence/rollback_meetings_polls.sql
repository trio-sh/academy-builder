-- Rollback of 20270275000000_meetings_polls.sql. Removes the polls and their votes (the rows are lost). Safe to run twice.
begin;
drop trigger if exists meeting_polls_on_end_trg on public.meetings;
drop function if exists public.meeting_polls_on_end();
drop function if exists public.meeting_poll_start(uuid, text, text[], boolean, boolean);
drop function if exists public.meeting_poll_vote(uuid, integer[]);
drop function if exists public.meeting_poll_close(uuid);
drop function if exists public.meeting_poll_my_votes(uuid);
drop function if exists public.meeting_poll_voters(uuid);
drop table if exists public.meeting_poll_salts;
drop table if exists public.meeting_poll_ballots;
drop table if exists public.meeting_polls;        -- also leaves the realtime publication
drop function if exists public.meeting_poll_key(uuid, uuid);
drop function if exists public.meeting_poll_can_read(uuid);
commit;
notify pgrst, 'reload schema';

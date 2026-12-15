-- Rollback of 20270268000000_meetings_attendance_and_reschedule.sql. Removes the attendance record (the rows are lost: export the report first if they should be kept) and the move/cancel functions and columns.
begin;
drop function if exists public.meeting_attendance_ping(uuid, boolean);
drop function if exists public.meeting_attendance_list(uuid);
drop function if exists public.meeting_attendance_report(timestamptz, timestamptz);
drop function if exists public.meeting_reschedule(uuid, timestamptz, integer, text);
drop function if exists public.meeting_cancel(uuid);
drop table if exists public.meeting_attendance;
alter table public.meetings drop column if exists cancelled_at;
alter table public.meetings drop column if exists schedule_version;
commit;

-- Rollback of 20270268100000_attendance_forget.sql (the audit log is lost with it: export it first if it matters).
begin;
drop function if exists public.meeting_attendance_forget(uuid);
drop table if exists public.meeting_attendance_audit;
commit;

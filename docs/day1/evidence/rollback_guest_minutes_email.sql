-- Rollback of 20270277000000_guest_minutes_email.sql (addresses already left stay on the guest records until the meeting is deleted).
begin;
drop function if exists public.meeting_guest_set_email(uuid, text);
commit;

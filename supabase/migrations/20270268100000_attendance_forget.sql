-- An administrator can remove the attendance rows of a meeting that has already been deleted (test meetings, or a mistake). The record is otherwise kept: a meeting that still exists cannot be forgotten this way,
-- and every use is written to a log that records who did it, when, which meeting and how many rows.
create table if not exists public.meeting_attendance_audit (
  audit_id bigint generated always as identity primary key,
  done_at timestamptz not null default now(),
  done_by uuid not null,
  meeting_id uuid not null,
  meeting_title text,
  rows_removed integer not null
);
alter table public.meeting_attendance_audit enable row level security;      -- no policy: written by the function below, read by the server
revoke all on public.meeting_attendance_audit from public, anon, authenticated;

create or replace function public.meeting_attendance_forget(p_meeting uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer; t text;
begin
  if not public.is_admin() then raise exception 'ATTENDANCE_ADMIN_ONLY'; end if;
  if exists (select 1 from public.meetings where meeting_id = p_meeting) then raise exception 'ATTENDANCE_MEETING_STILL_EXISTS'; end if;
  select max(meeting_title) into t from public.meeting_attendance where meeting_id = p_meeting;
  delete from public.meeting_attendance where meeting_id = p_meeting; get diagnostics n = row_count;
  if n > 0 then insert into public.meeting_attendance_audit(done_by, meeting_id, meeting_title, rows_removed) values (auth.uid(), p_meeting, t, n); end if;
  return n;
end $$;
revoke all on function public.meeting_attendance_forget(uuid) from public, anon;
grant execute on function public.meeting_attendance_forget(uuid) to authenticated;
notify pgrst, 'reload schema';

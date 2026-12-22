-- A guest who joined on the shared link may leave an email address, only to be sent the minutes of that one meeting. A guest invited by address already has theirs (it cannot be changed here).
create or replace function public.meeting_guest_set_email(p_meeting uuid, p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); e text := lower(btrim(coalesce(p_email, '')));
begin
  if me is null or not exists (select 1 from public.meeting_guests g where g.guest_id = me and g.meeting_id = p_meeting) then raise exception 'MEETING_NOT_A_GUEST'; end if;
  if e = '' then return; end if;                                                      -- nothing given: nothing kept
  if length(e) > 254 or e !~ '^[^[:space:]@<>",;]+@[^[:space:]@<>",;]+\.[^[:space:]@<>",;]{2,}$' then raise exception 'MEETING_INVITE_EMAIL_INVALID'; end if;
  update public.meeting_guests set email = e where guest_id = me and meeting_id = p_meeting and email is null;      -- only if none is kept yet
end $$;
revoke all on function public.meeting_guest_set_email(uuid, text) from public, anon, authenticated;
grant execute on function public.meeting_guest_set_email(uuid, text) to meeting_guest;
notify pgrst, 'reload schema';

-- Meetings, phase 5: recording. The host's browser records the meeting (everyone's picture and sound mixed into one video) and saves it in two minute parts to a private bucket; everyone in the meeting sees a notice
-- while it runs; for a mentor and candidate meeting it needs both people to agree; only people let into the meeting can watch it (never guests); the host can delete it; it is removed after 90 days.

alter table public.meetings add column if not exists recording boolean not null default false;
alter table public.meetings add column if not exists recording_id uuid;

create table if not exists public.meeting_recording_consent (
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  user_id uuid not null,
  agreed boolean not null,
  updated_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);
create table if not exists public.meeting_recordings (
  recording_id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  started_by uuid not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  status text not null default 'recording' check (status in ('recording', 'ready', 'deleted')),
  last_part_at timestamptz,
  parts integer not null default 0,
  seconds integer not null default 0,
  expires_at timestamptz not null default now() + interval '90 days'
);
create index if not exists meeting_recordings_meeting_idx on public.meeting_recordings (meeting_id, started_at);
create table if not exists public.meeting_recording_parts (
  recording_id uuid not null references public.meeting_recordings(recording_id) on delete cascade,
  part integer not null check (part between 1 and 300),
  path text not null unique,
  bytes bigint not null check (bytes between 1 and 52428800),
  seconds integer not null check (seconds between 1 and 600),
  created_at timestamptz not null default now(),
  primary key (recording_id, part)
);
alter table public.meeting_recording_consent enable row level security;
alter table public.meeting_recordings enable row level security;
alter table public.meeting_recording_parts enable row level security;
revoke all on public.meeting_recording_consent, public.meeting_recordings, public.meeting_recording_parts from public, anon, authenticated, meeting_guest;
grant select on public.meeting_recording_consent, public.meeting_recordings, public.meeting_recording_parts to authenticated;     -- guests never read recordings

drop policy if exists meeting_recording_consent_read on public.meeting_recording_consent;
create policy meeting_recording_consent_read on public.meeting_recording_consent for select to authenticated using (user_id = auth.uid() or public.meeting_admitted(meeting_id));
drop policy if exists meeting_recordings_read on public.meeting_recordings;
create policy meeting_recordings_read on public.meeting_recordings for select to authenticated using (status <> 'deleted' and expires_at > now() and public.meeting_admitted(meeting_id));
drop policy if exists meeting_recording_parts_read on public.meeting_recording_parts;
create policy meeting_recording_parts_read on public.meeting_recording_parts for select to authenticated
  using (exists (select 1 from public.meeting_recordings r where r.recording_id = meeting_recording_parts.recording_id and r.status <> 'deleted' and r.expires_at > now() and public.meeting_admitted(r.meeting_id)));

-- is the recording running: the host started it and, for a mentor and candidate meeting, everyone in it has agreed
create or replace function public.meeting_recording_consented(p_meeting uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select m.kind <> 'mentor_candidate' or
      (select count(*) from public.meeting_members mm where mm.meeting_id = m.meeting_id)
        = (select count(*) from public.meeting_recording_consent c join public.meeting_members mm on mm.meeting_id = c.meeting_id and mm.user_id = c.user_id where c.meeting_id = m.meeting_id and c.agreed)
    from public.meetings m where m.meeting_id = p_meeting), false)
$$;

create or replace function public.meeting_set_recording_consent(p_meeting uuid, p_agreed boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.meeting_member(p_meeting) then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  if p_agreed is null then raise exception 'MEETING_CONSENT_INVALID'; end if;
  insert into public.meeting_recording_consent(meeting_id, user_id, agreed) values (p_meeting, auth.uid(), p_agreed)
    on conflict (meeting_id, user_id) do update set agreed = excluded.agreed, updated_at = now();
  -- in a mentor and candidate meeting one person saying no stops the recording for everyone
  if not p_agreed then update public.meetings set recording = false where meeting_id = p_meeting and kind = 'mentor_candidate' and recording; end if;
end $$;

create or replace function public.meeting_recording_start(p_meeting uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare m public.meetings; rid uuid;
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  select * into m from public.meetings where meeting_id = p_meeting and status = 'open';
  if not found then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  if m.recording then raise exception 'MEETING_RECORDING_ALREADY'; end if;
  if not public.meeting_recording_consented(p_meeting) then raise exception 'MEETING_RECORDING_NEEDS_CONSENT'; end if;
  insert into public.meeting_recordings(meeting_id, started_by) values (p_meeting, auth.uid()) returning recording_id into rid;
  update public.meetings set recording = true, recording_id = rid where meeting_id = p_meeting;
  return rid;
end $$;

-- a part has been uploaded (the host's browser saved it to the bucket under this recording's own folder)
create or replace function public.meeting_recording_part(p_recording uuid, p_part integer, p_bytes bigint, p_seconds integer) returns void
language plpgsql security definer set search_path = public as $$
declare r public.meeting_recordings; pth text;
begin
  select * into r from public.meeting_recordings where recording_id = p_recording;
  if not found or not public.meeting_is_host(r.meeting_id) then raise exception 'MEETING_HOST_ONLY'; end if;
  if r.status <> 'recording' then raise exception 'MEETING_RECORDING_CLOSED'; end if;
  pth := r.meeting_id::text || '/' || r.recording_id::text || '/part-' || lpad(p_part::text, 4, '0') || '.webm';
  if p_part is null or p_part not between 1 and 300 or p_bytes is null or p_bytes not between 1 and 52428800 or p_seconds is null or p_seconds not between 1 and 600 then raise exception 'MEETING_RECORDING_PART_INVALID'; end if;
  if to_regclass('storage.objects') is not null then
    if not exists (select 1 from storage.objects o where o.bucket_id = 'meeting-recordings' and o.name = pth) then raise exception 'MEETING_RECORDING_PART_MISSING'; end if;
  end if;
  insert into public.meeting_recording_parts(recording_id, part, path, bytes, seconds) values (p_recording, p_part, pth, p_bytes, p_seconds)
    on conflict (recording_id, part) do update set bytes = excluded.bytes, seconds = excluded.seconds, created_at = now();
  update public.meeting_recordings set last_part_at = now(), parts = (select count(*) from public.meeting_recording_parts x where x.recording_id = p_recording),
    seconds = (select coalesce(sum(x.seconds), 0) from public.meeting_recording_parts x where x.recording_id = p_recording) where recording_id = p_recording;
end $$;

create or replace function public.meeting_recording_stop(p_recording uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r public.meeting_recordings;
begin
  select * into r from public.meeting_recordings where recording_id = p_recording;
  if not found or not public.meeting_is_host(r.meeting_id) then raise exception 'MEETING_HOST_ONLY'; end if;
  update public.meeting_recordings set status = 'ready', ended_at = coalesce(ended_at, now()) where recording_id = p_recording and status = 'recording';
  update public.meetings set recording = false where meeting_id = r.meeting_id and recording_id = p_recording;
end $$;

-- the host deletes a recording: its record is marked deleted and the paths come back so the browser can remove the files
create or replace function public.meeting_recording_delete(p_recording uuid) returns text[]
language plpgsql security definer set search_path = public as $$
declare r public.meeting_recordings; paths text[];
begin
  select * into r from public.meeting_recordings where recording_id = p_recording;
  if not found or not public.meeting_is_host(r.meeting_id) then raise exception 'MEETING_HOST_ONLY'; end if;
  select coalesce(array_agg(path order by part), '{}') into paths from public.meeting_recording_parts where recording_id = p_recording;
  delete from public.meeting_recording_parts where recording_id = p_recording;
  update public.meeting_recordings set status = 'deleted', ended_at = coalesce(ended_at, now()) where recording_id = p_recording;
  update public.meetings set recording = false where meeting_id = r.meeting_id and recording_id = p_recording;
  return paths;
end $$;

-- a meeting with recordings cannot be deleted until they are (its files would be left behind)
create or replace function public.meeting_delete(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and host_id = auth.uid()) then raise exception 'MEETING_HOST_ONLY'; end if;
  if exists (select 1 from public.meetings where meeting_id = p_meeting and status = 'open') then raise exception 'MEETING_END_IT_FIRST'; end if;
  if exists (select 1 from public.meeting_recordings where meeting_id = p_meeting and status <> 'deleted') then raise exception 'MEETING_DELETE_RECORDINGS_FIRST'; end if;
  delete from public.meetings where meeting_id = p_meeting;
end $$;

-- for the server: close recordings whose host went away without stopping them (the meeting ended, or no part for 15 minutes), and list the expired ones so their files can be removed
create or replace function public.meeting_recording_sweep() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update public.meeting_recordings r set status = 'ready', ended_at = coalesce(r.ended_at, now())
   where r.status = 'recording' and (exists (select 1 from public.meetings m where m.meeting_id = r.meeting_id and m.status = 'ended') or coalesce(r.last_part_at, r.started_at) < now() - interval '15 minutes');
  get diagnostics n = row_count;
  update public.meetings m set recording = false where m.recording and not exists (select 1 from public.meeting_recordings r where r.recording_id = m.recording_id and r.status = 'recording');
  return n;
end $$;
create or replace function public.meeting_recording_expired(p_limit integer default 20) returns table (recording_id uuid, path text)
language sql stable security definer set search_path = public as $$
  select r.recording_id, p.path from public.meeting_recordings r join public.meeting_recording_parts p on p.recording_id = r.recording_id
   where r.status <> 'deleted' and r.expires_at <= now() order by r.expires_at, p.part limit greatest(1, least(coalesce(p_limit, 20), 200))
$$;
create or replace function public.meeting_recording_forget(p_recording uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.meeting_recording_parts where recording_id = p_recording;
  update public.meeting_recordings set status = 'deleted' where recording_id = p_recording;
end $$;

-- ---------- the private bucket, and who may put files in it, read them, remove them
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('meeting-recordings', 'meeting-recordings', false, 52428800, array['video/webm'])
on conflict (id) do update set public = false, file_size_limit = 52428800, allowed_mime_types = array['video/webm'];

-- the meeting a file belongs to: its first folder, if the name is exactly <meeting>/<recording>/part-NNNN.webm
create or replace function public.meeting_recording_object(p_name text) returns uuid[]
language sql immutable as $$
  select case when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/part-[0-9]{4}\.webm$'
              then array[substr(p_name, 1, 36)::uuid, substr(p_name, 38, 36)::uuid] end
$$;
create or replace function public.meeting_recording_may_add(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select public.meeting_is_host(o[1]) and exists (select 1 from public.meeting_recordings r where r.recording_id = o[2] and r.meeting_id = o[1] and r.status = 'recording') from (select public.meeting_recording_object(p_name) o) x where o is not null), false)
$$;
create or replace function public.meeting_recording_may_read(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select public.meeting_is_host(o[1]) or (public.meeting_admitted(o[1]) and exists (select 1 from public.meeting_recordings r where r.recording_id = o[2] and r.meeting_id = o[1] and r.status <> 'deleted' and r.expires_at > now())) from (select public.meeting_recording_object(p_name) o) x where o is not null), false)   -- the host always sees their own meeting's files, so they can remove them after deleting the recording
$$;
create or replace function public.meeting_recording_may_remove(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select public.meeting_is_host(o[1]) from (select public.meeting_recording_object(p_name) o) x where o is not null), false)
$$;
drop policy if exists meeting_recordings_add on storage.objects;
create policy meeting_recordings_add on storage.objects for insert to authenticated with check (bucket_id = 'meeting-recordings' and public.meeting_recording_may_add(name));
drop policy if exists meeting_recordings_view on storage.objects;
create policy meeting_recordings_view on storage.objects for select to authenticated using (bucket_id = 'meeting-recordings' and public.meeting_recording_may_read(name));
drop policy if exists meeting_recordings_remove on storage.objects;
create policy meeting_recordings_remove on storage.objects for delete to authenticated using (bucket_id = 'meeting-recordings' and public.meeting_recording_may_remove(name));

revoke all on function public.meeting_recording_consented(uuid), public.meeting_set_recording_consent(uuid, boolean), public.meeting_recording_start(uuid), public.meeting_recording_part(uuid, integer, bigint, integer),
  public.meeting_recording_stop(uuid), public.meeting_recording_delete(uuid), public.meeting_delete(uuid), public.meeting_recording_sweep(), public.meeting_recording_expired(integer), public.meeting_recording_forget(uuid),
  public.meeting_recording_object(text), public.meeting_recording_may_add(text), public.meeting_recording_may_read(text), public.meeting_recording_may_remove(text) from public, anon, authenticated, meeting_guest;
grant execute on function public.meeting_set_recording_consent(uuid, boolean), public.meeting_recording_start(uuid), public.meeting_recording_part(uuid, integer, bigint, integer), public.meeting_recording_stop(uuid),
  public.meeting_recording_delete(uuid), public.meeting_delete(uuid), public.meeting_recording_object(text), public.meeting_recording_may_add(text), public.meeting_recording_may_read(text), public.meeting_recording_may_remove(text) to authenticated;
grant execute on function public.meeting_recording_sweep(), public.meeting_recording_expired(integer), public.meeting_recording_forget(uuid) to service_role;

do $rt$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['meeting_recordings', 'meeting_recording_consent'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then execute format('alter publication supabase_realtime add table public.%I', t); end if;
    end loop;
  end if;
end $rt$;
notify pgrst, 'reload schema';

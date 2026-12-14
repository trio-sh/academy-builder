-- Meetings, phase 3: captions, a transcript and notes. Off unless the host turns it on; for a meeting between a mentor and a candidate it also needs both of them to agree. Each person's own words are written
-- under their own name by the database (never a name the browser claims), only people let into the meeting can read them, the host can delete them, and they expire after 90 days.

alter table public.meetings add column if not exists transcribe boolean not null default false;
alter table public.meetings add column if not exists transcript_cleared_at timestamptz;      -- changes when the host deletes the transcript, so open screens know to reload

create table if not exists public.meeting_transcript_consent (
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  agreed boolean not null,
  updated_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);
create table if not exists public.meeting_captions (
  caption_id bigint generated always as identity primary key,
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  speaker_id uuid references public.profiles(id) on delete set null,
  body text not null check (length(body) between 1 and 1000),
  spoken_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days'
);
create index if not exists meeting_captions_meeting_idx on public.meeting_captions (meeting_id, caption_id);
create table if not exists public.meeting_notes (
  meeting_id uuid primary key references public.meetings(meeting_id) on delete cascade,
  body text not null check (length(body) between 1 and 8000),
  made_by uuid references public.profiles(id) on delete set null,
  made_at timestamptz not null default now(),
  source text not null default 'ai'
);
alter table public.meeting_transcript_consent enable row level security;
alter table public.meeting_captions enable row level security;
alter table public.meeting_notes enable row level security;
revoke all on public.meeting_transcript_consent, public.meeting_captions, public.meeting_notes from anon, authenticated;
grant select on public.meeting_transcript_consent, public.meeting_captions, public.meeting_notes to authenticated;

-- is the transcript running for this meeting: the host turned it on and, for a mentor and candidate meeting, everyone in it has agreed
create or replace function public.meeting_transcript_active(p_meeting uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select m.transcribe and m.status = 'open' and (m.kind <> 'mentor_candidate' or
      (select count(*) from public.meeting_members mm where mm.meeting_id = m.meeting_id)
        = (select count(*) from public.meeting_transcript_consent c join public.meeting_members mm on mm.meeting_id = c.meeting_id and mm.user_id = c.user_id where c.meeting_id = m.meeting_id and c.agreed))
    from public.meetings m where m.meeting_id = p_meeting), false)
$$;
-- may this person's words be taken down: it is running, they are in the call, and they have not said no (a mentor and candidate meeting needs their yes)
create or replace function public.meeting_may_caption(p_meeting uuid, p_user uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and public.meeting_transcript_active(p_meeting) and public.meeting_admitted(p_meeting, p_user)
    and not exists (select 1 from public.meeting_transcript_consent c where c.meeting_id = p_meeting and c.user_id = p_user and not c.agreed)
$$;

drop policy if exists meeting_consent_read on public.meeting_transcript_consent;
create policy meeting_consent_read on public.meeting_transcript_consent for select to authenticated using (user_id = auth.uid() or public.meeting_admitted(meeting_id));
drop policy if exists meeting_captions_read on public.meeting_captions;
create policy meeting_captions_read on public.meeting_captions for select to authenticated using (expires_at > now() and public.meeting_admitted(meeting_id));
drop policy if exists meeting_notes_read on public.meeting_notes;
create policy meeting_notes_read on public.meeting_notes for select to authenticated using (made_at + interval '90 days' > now() and public.meeting_admitted(meeting_id));

-- the host turns the transcript on or off (the host's own agreement is given by turning it on)
create or replace function public.meeting_set_transcription(p_meeting uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  if not exists (select 1 from public.meetings where meeting_id = p_meeting and status = 'open') then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  update public.meetings set transcribe = coalesce(p_on, false) where meeting_id = p_meeting;
  if p_on then
    insert into public.meeting_transcript_consent(meeting_id, user_id, agreed) values (p_meeting, auth.uid(), true)
      on conflict (meeting_id, user_id) do update set agreed = true, updated_at = now();
  end if;
end $$;
-- a person says yes or no to having their own words taken down
create or replace function public.meeting_set_my_consent(p_meeting uuid, p_agreed boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.meeting_member(p_meeting) then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  if p_agreed is null then raise exception 'MEETING_CONSENT_INVALID'; end if;
  insert into public.meeting_transcript_consent(meeting_id, user_id, agreed) values (p_meeting, auth.uid(), p_agreed)
    on conflict (meeting_id, user_id) do update set agreed = excluded.agreed, updated_at = now();
end $$;
-- one finished phrase of what this person said; the speaker is the signed-in person, whatever the browser says
create or replace function public.meeting_add_caption(p_meeting uuid, p_text text) returns bigint
language plpgsql security definer set search_path = public as $$
declare t text := btrim(regexp_replace(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]+', ' ', 'g'), '[[:space:]]+', ' ', 'g')); cid bigint;
begin
  if not public.meeting_may_caption(p_meeting) then raise exception 'MEETING_TRANSCRIPT_OFF'; end if;
  if length(t) = 0 or length(t) > 1000 then raise exception 'MEETING_CAPTION_INVALID'; end if;
  if (select count(*) from public.meeting_captions c where c.meeting_id = p_meeting and c.speaker_id = auth.uid() and c.spoken_at > now() - interval '60 seconds') >= 40 then raise exception 'MEETING_CAPTION_RATE'; end if;
  insert into public.meeting_captions(meeting_id, speaker_id, body) values (p_meeting, auth.uid(), t) returning caption_id into cid;
  return cid;
end $$;
-- the host deletes the transcript and the notes
create or replace function public.meeting_delete_transcript(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  delete from public.meeting_captions where meeting_id = p_meeting;
  delete from public.meeting_notes where meeting_id = p_meeting;
  update public.meetings set transcript_cleared_at = now() where meeting_id = p_meeting;
end $$;
-- expired transcripts and notes are removed (they are already unreadable at 90 days); for the server's own use
create or replace function public.meeting_purge_expired() returns integer
language plpgsql security definer set search_path = public as $$
declare a integer; b integer;
begin
  delete from public.meeting_captions where expires_at <= now(); get diagnostics a = row_count;
  delete from public.meeting_notes where made_at + interval '90 days' <= now(); get diagnostics b = row_count;
  return a + b;
end $$;

revoke all on function public.meeting_transcript_active(uuid), public.meeting_may_caption(uuid, uuid), public.meeting_set_transcription(uuid, boolean), public.meeting_set_my_consent(uuid, boolean),
  public.meeting_add_caption(uuid, text), public.meeting_delete_transcript(uuid), public.meeting_purge_expired() from public, anon, authenticated;
grant execute on function public.meeting_transcript_active(uuid), public.meeting_set_transcription(uuid, boolean), public.meeting_set_my_consent(uuid, boolean),
  public.meeting_add_caption(uuid, text), public.meeting_delete_transcript(uuid) to authenticated;
grant execute on function public.meeting_purge_expired() to service_role;

do $rt$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['meeting_captions', 'meeting_transcript_consent', 'meeting_notes'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $rt$;

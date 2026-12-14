-- Meetings, phase 3b: when a meeting ends, its transcript is turned into notes by itself, the notes are posted to the Board forum (board meetings) and emailed to the people who were in it.
-- Board and employer meetings start with the transcript on (everyone sees the notice and can say no to their own words); mentor and candidate meetings stay off until both agree.

-- ---------- the Board forum: administrators only
create table if not exists public.board_forum_channels (
  channel_id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,40}$'),
  title text not null check (length(title) between 1 and 80)
);
insert into public.board_forum_channels(slug, title) values ('general', 'General') on conflict (slug) do nothing;
create table if not exists public.board_forum_posts (
  post_id bigint generated always as identity primary key,
  channel_id uuid not null references public.board_forum_channels(channel_id) on delete cascade,
  parent_id bigint references public.board_forum_posts(post_id) on delete cascade,
  author_id uuid references public.profiles(id) on delete set null,
  kind text not null default 'post' check (kind in ('post', 'meeting_summary')),
  meeting_id uuid references public.meetings(meeting_id) on delete set null,
  title text check (title is null or length(title) <= 200),
  body text not null check (length(body) between 1 and 8000),
  created_at timestamptz not null default now()
);
create index if not exists board_forum_posts_channel_idx on public.board_forum_posts (channel_id, post_id desc);
create unique index if not exists board_forum_one_summary_per_meeting on public.board_forum_posts (meeting_id) where kind = 'meeting_summary';
alter table public.board_forum_channels enable row level security;
alter table public.board_forum_posts enable row level security;
revoke all on public.board_forum_channels, public.board_forum_posts from anon, authenticated;
grant select on public.board_forum_channels, public.board_forum_posts to authenticated;
drop policy if exists board_forum_channels_read on public.board_forum_channels;
create policy board_forum_channels_read on public.board_forum_channels for select to authenticated using (public.is_admin());
drop policy if exists board_forum_posts_read on public.board_forum_posts;
create policy board_forum_posts_read on public.board_forum_posts for select to authenticated using (public.is_admin());

-- an administrator writes a post or a reply (a reply goes under a post of the same channel, one level only)
create or replace function public.board_forum_post(p_channel text, p_body text, p_parent bigint default null, p_title text default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare ch uuid; b text := btrim(coalesce(p_body, '')); par public.board_forum_posts; pid bigint;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'FORUM_ADMIN_ONLY'; end if;
  select channel_id into ch from public.board_forum_channels where slug = p_channel;
  if ch is null then raise exception 'FORUM_CHANNEL_UNKNOWN'; end if;
  if length(b) = 0 or length(b) > 8000 then raise exception 'FORUM_POST_INVALID'; end if;
  if p_title is not null and length(btrim(p_title)) > 200 then raise exception 'FORUM_POST_INVALID'; end if;
  if p_parent is not null then
    select * into par from public.board_forum_posts where post_id = p_parent;
    if not found or par.channel_id <> ch or par.parent_id is not null then raise exception 'FORUM_REPLY_INVALID'; end if;
  end if;
  insert into public.board_forum_posts(channel_id, parent_id, author_id, body, title) values (ch, p_parent, auth.uid(), b, nullif(btrim(coalesce(p_title, '')), '')) returning post_id into pid;
  return pid;
end $$;
-- the author removes their own post (a summary the server posted can be removed by any administrator)
create or replace function public.board_forum_delete(p_post bigint) returns void
language plpgsql security definer set search_path = public as $$
declare p public.board_forum_posts;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'FORUM_ADMIN_ONLY'; end if;
  select * into p from public.board_forum_posts where post_id = p_post;
  if not found then return; end if;
  if p.author_id is distinct from auth.uid() and p.kind <> 'meeting_summary' then raise exception 'FORUM_AUTHOR_ONLY'; end if;
  delete from public.board_forum_posts where post_id = p_post;
end $$;

-- ---------- board and employer meetings start with the transcript on; a mentor and candidate meeting never does
create or replace function public.meetings_default_transcript() returns trigger
language plpgsql as $$
begin
  new.transcribe := new.kind in ('board', 'admin_employer');
  return new;
end $$;
drop trigger if exists meetings_default_transcript_trg on public.meetings;
create trigger meetings_default_transcript_trg before insert on public.meetings for each row execute function public.meetings_default_transcript();

-- ---------- the wrap-up after a meeting
alter table public.meetings add column if not exists wrapup_status text check (wrapup_status in ('pending', 'working', 'done', 'skipped', 'failed'));
alter table public.meetings add column if not exists wrapup_at timestamptz;
alter table public.meetings add column if not exists wrapup_tries integer not null default 0;
alter table public.meetings add column if not exists wrapup_emailed_at timestamptz;
alter table public.meetings add column if not exists wrapup_posted_at timestamptz;

-- when a meeting that had the transcript on ends, a wrap-up is due
create or replace function public.meetings_mark_wrapup() returns trigger
language plpgsql as $$
begin
  if new.status = 'ended' and old.status is distinct from 'ended' and new.transcribe and new.wrapup_status is null then new.wrapup_status := 'pending'; end if;
  return new;
end $$;
drop trigger if exists meetings_mark_wrapup_trg on public.meetings;
create trigger meetings_mark_wrapup_trg before update on public.meetings for each row execute function public.meetings_mark_wrapup();

-- for the server: take the wrap-ups that are due. A meeting nobody ended is ended here once nothing has been said for 45 minutes (or two hours after it was made with nothing said and
-- the transcript on). A claim lasts 15 minutes; a failed one is tried again, three times at most. Optionally only one meeting.
create or replace function public.meeting_wrapup_claim(p_limit integer default 5, p_meeting uuid default null) returns table (meeting_id uuid)
language plpgsql security definer set search_path = public as $$
begin
  update public.meetings m set status = 'ended'
   where m.status = 'open' and m.transcribe and (p_meeting is null or m.meeting_id = p_meeting)
     and exists (select 1 from public.meeting_captions c where c.meeting_id = m.meeting_id)
     and (select max(c.spoken_at) from public.meeting_captions c where c.meeting_id = m.meeting_id) < now() - interval '45 minutes';
  return query
    with due as (
      select m.meeting_id from public.meetings m
       where m.status = 'ended' and m.transcribe and (p_meeting is null or m.meeting_id = p_meeting)
         and ((m.wrapup_status = 'pending')
           or (m.wrapup_status = 'working' and m.wrapup_at < now() - interval '15 minutes' and m.wrapup_tries < 3)
           or (m.wrapup_status = 'failed' and m.wrapup_tries < 3 and m.wrapup_at < now() - interval '5 minutes'))
       order by m.created_at limit greatest(1, least(coalesce(p_limit, 5), 20)) for update skip locked)
    update public.meetings m set wrapup_status = 'working', wrapup_at = now(), wrapup_tries = m.wrapup_tries + 1 from due where m.meeting_id = due.meeting_id returning m.meeting_id;
end $$;
-- for the server: record how the wrap-up went
create or replace function public.meeting_wrapup_finish(p_meeting uuid, p_status text, p_posted boolean default false, p_emailed boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_status not in ('done', 'skipped', 'failed') then raise exception 'WRAPUP_STATUS_INVALID'; end if;
  update public.meetings set wrapup_status = p_status, wrapup_at = now(),
    wrapup_posted_at = case when p_posted then coalesce(wrapup_posted_at, now()) else wrapup_posted_at end,
    wrapup_emailed_at = case when p_emailed then coalesce(wrapup_emailed_at, now()) else wrapup_emailed_at end
   where meeting_id = p_meeting and wrapup_status = 'working';
end $$;

revoke all on function public.board_forum_post(text, text, bigint, text), public.board_forum_delete(bigint), public.meeting_wrapup_claim(integer, uuid), public.meeting_wrapup_finish(uuid, text, boolean, boolean), public.meetings_default_transcript(), public.meetings_mark_wrapup() from public, anon, authenticated;
grant execute on function public.board_forum_post(text, text, bigint, text), public.board_forum_delete(bigint) to authenticated;
grant execute on function public.meeting_wrapup_claim(integer, uuid), public.meeting_wrapup_finish(uuid, text, boolean, boolean) to service_role;

do $rt$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'board_forum_posts') then
    alter publication supabase_realtime add table public.board_forum_posts;
  end if;
end $rt$;

-- Meetings: quick polls. The host (and only the host) launches a poll in a live meeting: a question and 2 to 8 options, one choice or several, named or anonymous. Everyone let into the meeting, accounts and guests
-- alike, sees it appear, votes (and may change the vote until the host closes it) and sees the counts move. Closed polls stay with the meeting, and its notes list them. Deleting the meeting deletes them.
--
-- What is readable, and by whom:
--   meeting_polls            the question, options and the COUNTS only (no names): readable by people let into the meeting (and, once it has ended, by the accounts that were members), by accounts and by guests, so the
--                            realtime feed works for both. It is in the realtime publication: every vote updates the counts on the row.
--   meeting_poll_ballots     who chose what. No one can read it directly; only the functions below. For a named poll the key is the person's id and only the host can list who chose what (meeting_poll_voters).
--                            For an anonymous poll the key is a hash of the person's id and a secret kept for that poll alone; the secret is thrown away when the poll closes, so afterwards nobody can tell who chose what,
--                            and while it is open no function returns it to anyone.
--   meeting_poll_salts       that secret. No one can read it.
-- Writes go through the functions only. Rollback: docs/day1/evidence/rollback_meetings_polls.sql.

create table if not exists public.meeting_polls (
  poll_id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.meetings(meeting_id) on delete cascade,
  seq integer not null,
  question text not null check (length(btrim(question)) between 1 and 200),
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 8),
  counts jsonb not null check (jsonb_typeof(counts) = 'array' and jsonb_array_length(counts) = jsonb_array_length(options)),
  voters integer not null default 0 check (voters >= 0),
  multiple boolean not null default false,
  anonymous boolean not null default false,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create unique index if not exists meeting_polls_one_open on public.meeting_polls (meeting_id) where status = 'open';
create unique index if not exists meeting_polls_seq on public.meeting_polls (meeting_id, seq);

create table if not exists public.meeting_poll_ballots (
  poll_id uuid not null references public.meeting_polls(poll_id) on delete cascade,
  voter_key text not null check (length(voter_key) between 1 and 64),
  choices integer[] not null check (cardinality(choices) between 1 and 8),
  changes integer not null default 1,
  voted_at timestamptz not null default now(),
  primary key (poll_id, voter_key)
);
create table if not exists public.meeting_poll_salts (
  poll_id uuid primary key references public.meeting_polls(poll_id) on delete cascade,
  salt text not null
);
alter table public.meeting_polls enable row level security;
alter table public.meeting_poll_ballots enable row level security;
alter table public.meeting_poll_salts enable row level security;
revoke all on public.meeting_polls, public.meeting_poll_ballots, public.meeting_poll_salts from public, anon, authenticated, meeting_guest;

-- may this person read the polls of the meeting: let in (a guest too); after it has ended, an account that was a member and was not sent away
create or replace function public.meeting_poll_can_read(p_meeting uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.meeting_member(p_meeting) and (
    public.meeting_admitted(p_meeting)
    or (exists (select 1 from public.meetings m where m.meeting_id = p_meeting and m.status = 'ended')
        and not exists (select 1 from public.meeting_guests g where g.guest_id = auth.uid())
        and not exists (select 1 from public.meeting_admissions a where a.meeting_id = p_meeting and a.user_id = auth.uid() and a.status in ('removed', 'denied'))))
$$;
drop policy if exists meeting_polls_read on public.meeting_polls;
create policy meeting_polls_read on public.meeting_polls for select to authenticated, meeting_guest using (public.meeting_poll_can_read(meeting_id));
grant select on public.meeting_polls to authenticated, meeting_guest;

-- the key under which a person's ballot is kept (null for an anonymous poll that has closed: the secret is gone)
create or replace function public.meeting_poll_key(p_poll uuid, p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when p.anonymous then (select encode(sha256(convert_to(s.salt || ':' || p_user::text, 'UTF8')), 'hex') from public.meeting_poll_salts s where s.poll_id = p.poll_id) else p_user::text end
    from public.meeting_polls p where p.poll_id = p_poll
$$;

-- the host launches a poll. Anonymous or not is asked for; if it is not said, a meeting with guests (a link) is anonymous and the others (board, employers, mentor and candidate) are named.
create or replace function public.meeting_poll_start(p_meeting uuid, p_question text, p_options text[], p_multiple boolean default false, p_anonymous boolean default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare m public.meetings; q text := btrim(regexp_replace(coalesce(p_question, ''), '[[:cntrl:]]+', ' ', 'g')); o text; clean text[] := '{}'; pid uuid; anon boolean; sq integer;
begin
  if auth.uid() is null then raise exception 'MEETING_SIGN_IN_REQUIRED'; end if;
  if not public.meeting_is_host(p_meeting) then raise exception 'MEETING_HOST_ONLY'; end if;
  select * into m from public.meetings where meeting_id = p_meeting for update;            -- one launch at a time per meeting
  if m.status <> 'open' then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;
  if length(q) not between 1 and 200 then raise exception 'MEETING_POLL_QUESTION_INVALID'; end if;
  if p_options is null or cardinality(p_options) not between 2 and 8 then raise exception 'MEETING_POLL_OPTIONS_INVALID'; end if;
  foreach o in array p_options loop
    o := btrim(regexp_replace(coalesce(o, ''), '[[:cntrl:]]+', ' ', 'g'));
    if length(o) not between 1 and 100 or lower(o) = any (select lower(x) from unnest(clean) x) then raise exception 'MEETING_POLL_OPTIONS_INVALID'; end if;
    clean := clean || o;
  end loop;
  if exists (select 1 from public.meeting_polls p where p.meeting_id = p_meeting and p.status = 'open') then raise exception 'MEETING_POLL_ALREADY_OPEN'; end if;
  select count(*) + 1 into sq from public.meeting_polls p where p.meeting_id = p_meeting;
  if sq > 30 then raise exception 'MEETING_POLL_TOO_MANY'; end if;
  anon := coalesce(p_anonymous, m.kind = 'open');
  insert into public.meeting_polls(meeting_id, seq, question, options, counts, multiple, anonymous, created_by)
    values (p_meeting, sq, q, to_jsonb(clean), (select jsonb_agg(0) from unnest(clean)), coalesce(p_multiple, false), anon, auth.uid()) returning poll_id into pid;
  if anon then insert into public.meeting_poll_salts(poll_id, salt) values (pid, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')); end if;
  return pid;
end $$;

-- a person in the meeting votes, or changes the vote, until the host closes the poll. One choice, or several if the poll allows it. At most 20 submissions each.
create or replace function public.meeting_poll_vote(p_poll uuid, p_choices integer[]) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); p public.meeting_polls; n integer; ch integer[]; k text; old integer[]; cnt integer;
begin
  if me is null then raise exception 'MEETING_SIGN_IN_REQUIRED'; end if;
  select * into p from public.meeting_polls x where x.poll_id = p_poll for update;
  if not found or not public.meeting_can_join(p.meeting_id) then raise exception 'MEETING_NOT_A_MEMBER_OR_ENDED'; end if;       -- not there, not in the meeting, removed, or the meeting is over: all look the same
  if p.status <> 'open' then raise exception 'MEETING_POLL_CLOSED'; end if;
  n := jsonb_array_length(p.options);
  if p_choices is null or cardinality(p_choices) < 1 or cardinality(p_choices) > n or exists (select 1 from unnest(p_choices) x where x is null or x not between 1 and n)
     or (select count(distinct x) from unnest(p_choices) x) <> cardinality(p_choices) or (not p.multiple and cardinality(p_choices) <> 1) then raise exception 'MEETING_POLL_CHOICE_INVALID'; end if;
  select array_agg(x order by x) into ch from unnest(p_choices) x;
  k := public.meeting_poll_key(p_poll, me);
  select b.choices, b.changes into old, cnt from public.meeting_poll_ballots b where b.poll_id = p_poll and b.voter_key = k;
  if found then
    if old = ch then return; end if;
    if cnt >= 20 then raise exception 'MEETING_POLL_TOO_MANY_CHANGES'; end if;
    update public.meeting_poll_ballots set choices = ch, changes = cnt + 1, voted_at = now() where poll_id = p_poll and voter_key = k;
  else
    insert into public.meeting_poll_ballots(poll_id, voter_key, choices) values (p_poll, k, ch);
  end if;
  update public.meeting_polls set
    counts = (select jsonb_agg(coalesce(c.n, 0) order by o.i) from generate_series(1, n) o(i) left join (select u as opt, count(*)::integer as n from public.meeting_poll_ballots b, unnest(b.choices) u where b.poll_id = p_poll group by u) c on c.opt = o.i),
    voters = (select count(*)::integer from public.meeting_poll_ballots b where b.poll_id = p_poll)
   where poll_id = p_poll;
end $$;

-- the host closes the poll: the counts are final, and an anonymous poll's secret is thrown away so nobody can ever tell who chose what
create or replace function public.meeting_poll_close(p_poll uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p public.meeting_polls;
begin
  select * into p from public.meeting_polls x where x.poll_id = p_poll for update;
  if not found or not public.meeting_is_host(p.meeting_id) then raise exception 'MEETING_HOST_ONLY'; end if;
  if p.status <> 'open' then raise exception 'MEETING_POLL_CLOSED'; end if;
  update public.meeting_polls set status = 'closed', closed_at = now() where poll_id = p_poll;
  delete from public.meeting_poll_salts where poll_id = p_poll;
end $$;

-- ending the meeting closes its open poll the same way
create or replace function public.meeting_polls_on_end() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.meeting_polls set status = 'closed', closed_at = now() where meeting_id = new.meeting_id and status = 'open';
  delete from public.meeting_poll_salts where poll_id in (select poll_id from public.meeting_polls where meeting_id = new.meeting_id);
  return null;
end $$;
drop trigger if exists meeting_polls_on_end_trg on public.meetings;
create trigger meeting_polls_on_end_trg after update of status on public.meetings for each row when (old.status is distinct from new.status and new.status = 'ended') execute function public.meeting_polls_on_end();

-- what I chose in each poll of this meeting (only mine; for an anonymous poll that has closed, nothing: the secret is gone)
create or replace function public.meeting_poll_my_votes(p_meeting uuid) returns table (poll_id uuid, choices integer[])
language sql stable security definer set search_path = public as $$
  select p.poll_id, b.choices from public.meeting_polls p
    join public.meeting_poll_ballots b on b.poll_id = p.poll_id and b.voter_key = public.meeting_poll_key(p.poll_id, auth.uid())
   where p.meeting_id = p_meeting and public.meeting_poll_can_read(p_meeting)
$$;

-- the host only, and only for a named poll: who chose what
create or replace function public.meeting_poll_voters(p_poll uuid) returns table (voter_id uuid, display_name text, choices integer[])
language plpgsql stable security definer set search_path = public as $$
declare p public.meeting_polls;
begin
  select * into p from public.meeting_polls x where x.poll_id = p_poll;
  if not found or not public.meeting_is_host(p.meeting_id) then raise exception 'MEETING_HOST_ONLY'; end if;
  if p.anonymous then raise exception 'MEETING_POLL_ANONYMOUS'; end if;
  return query select b.voter_key::uuid, coalesce(r.display_name, 'Guest'), b.choices
    from public.meeting_poll_ballots b left join public.meeting_roster(p.meeting_id) r on r.user_id = b.voter_key::uuid where b.poll_id = p_poll order by b.voted_at;
end $$;

revoke all on function public.meeting_poll_can_read(uuid), public.meeting_poll_key(uuid, uuid), public.meeting_poll_start(uuid, text, text[], boolean, boolean), public.meeting_poll_vote(uuid, integer[]),
  public.meeting_poll_close(uuid), public.meeting_polls_on_end(), public.meeting_poll_my_votes(uuid), public.meeting_poll_voters(uuid) from public, anon, authenticated, meeting_guest;
grant execute on function public.meeting_poll_can_read(uuid), public.meeting_poll_vote(uuid, integer[]), public.meeting_poll_my_votes(uuid) to authenticated, meeting_guest;
grant execute on function public.meeting_poll_start(uuid, text, text[], boolean, boolean), public.meeting_poll_close(uuid), public.meeting_poll_voters(uuid) to authenticated;

-- realtime: every vote updates the counts on the poll row. The row is readable by guests as well, so a guest's feed (which fails as a whole if one table in it is unreadable) works.
do $rt$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meeting_polls') then
    execute 'alter publication supabase_realtime add table public.meeting_polls';
  end if;
end $rt$;
notify pgrst, 'reload schema';

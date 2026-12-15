-- Internal ads: The 3rd Academy's own promotions on its own public pages. No outside advertiser, no billing, no ad network, nothing sent to a third party.
--
-- Two formats (decided by the founder): an inline ad in a space reserved in the page layout, and a small pop-up card that closes by itself. Every ad is for candidates, employers, or both.
-- Measurement is a count of views and clicks per ad, per place and per day, and nothing else: no cookie, no person, no address, so no consent notice is needed. How often one visitor has seen an ad
-- is kept on the visitor's own device and never reaches the database.
--
-- Who can do what:
--   anyone (signed in or not)  reads the ads that are live now through ads_public(), and adds one view or click through ad_count(); neither touches any other data.
--   an administrator           creates, changes, pauses and deletes ads through ad_save / ad_set_status / ad_delete, and reads the ads and the counts.
--   nobody                     writes a table directly; the rate-limit table cannot be read or written by anyone but the functions.
-- Counting is limited per ad and overall per minute, only for an ad that is live now (active, inside its dates, under its caps), and only for a place that exists, so it cannot be used to fill the table
-- or to write anything else. It is a count, not a proof of a person: a determined person can add to a count up to the limits, never beyond.
-- Rollback: docs/day1/evidence/rollback_internal_ads.sql.

-- The topics a page can have and the places an ad can sit. A new page or place needs a new migration (and src/lib/ads/topics.ts); a test keeps the two lists equal.
create or replace function public.ad_known_topics() returns text[] language sql immutable set search_path = public as $$
  select array['home', 'platform', 'employers', 'schools', 'learning', 'trust', 'careers', 'support']::text[]
$$;
create or replace function public.ad_known_placements() returns text[] language sql immutable set search_path = public as $$
  select array['home-end', 'platform-end', 'employers-end', 'schools-end', 'about-end', 'careers-end', 'press-end', 'blog-end', 'post-end', 'help-end', 'security-end', 'popup']::text[]
$$;

-- a link or image address is an internal path, or an https address with a real host: nothing else (no javascript:, data:, mailto:, protocol-relative or backslash tricks)
create or replace function public.ad_link_ok(v text) returns boolean language sql immutable set search_path = public as $$
  select v is not null and char_length(v) <= 500 and (
    (v ~ '^/([A-Za-z0-9._~%/-]*)(\?[A-Za-z0-9._~%/=&+,:@-]*)?(#[A-Za-z0-9._~%/=&+,:@-]*)?$' and v !~ '^//' and v !~ '\.\.')
    or v ~ '^https://[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(:[0-9]{1,5})?(/[^[:space:]<>"''`\\]*)?(\?[^[:space:]<>"''`\\]*)?(#[^[:space:]<>"''`\\]*)?$'
  )
$$;

-- the house wording rules, as for the site editor: retired product names and the non-American spelling are refused (written in pieces so this file does not carry the retired words whole)
create or replace function public.ad_wording_ok(v text) returns boolean language sql immutable set search_path = public as $$
  select v is not null and v !~ '[<>]' and v !~* ('skill\s+pass' || 'port|mentor-gated|behaviou' || 'ral')
$$;

create table if not exists public.ads (
  ad_id uuid primary key default gen_random_uuid(),
  headline text not null check (char_length(btrim(headline)) between 3 and 70 and public.ad_wording_ok(headline)),
  line text not null check (char_length(btrim(line)) between 3 and 140 and public.ad_wording_ok(line)),
  button_label text not null check (char_length(btrim(button_label)) between 2 and 28 and public.ad_wording_ok(button_label)),
  link text not null constraint ads_link_check check (public.ad_link_ok(link)),
  image_url text constraint ads_image_url_check check (image_url is null or public.ad_link_ok(image_url)),
  image_alt text check (image_alt is null or (char_length(image_alt) <= 140 and public.ad_wording_ok(image_alt))),
  audience text not null check (audience in ('candidate', 'employer', 'both')),
  topics text[] not null default '{}' check (topics <@ public.ad_known_topics() and cardinality(topics) <= 8),
  placements text[] not null default '{}' check (placements <@ public.ad_known_placements() and cardinality(placements) <= 16),   -- empty: every place
  format text not null default 'inline' check (format in ('inline', 'popup', 'both')),
  priority integer not null default 50 check (priority between 0 and 100),
  status text not null default 'draft' check (status in ('draft', 'active', 'paused')),
  starts_at timestamptz,
  ends_at timestamptz,
  max_impressions bigint check (max_impressions is null or max_impressions > 0),
  max_clicks bigint check (max_clicks is null or max_clicks > 0),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ads_dates_check check (starts_at is null or ends_at is null or ends_at > starts_at),
  constraint ads_image_needs_alt_check check (image_url is null or char_length(btrim(coalesce(image_alt, ''))) > 0)      -- a picture always has a description
);
create index if not exists ads_status_idx on public.ads (status);

create table if not exists public.ad_daily_counts (
  ad_id uuid not null references public.ads(ad_id) on delete cascade,
  day date not null,
  placement text not null check (placement = any (public.ad_known_placements())),
  impressions bigint not null default 0 check (impressions >= 0),
  clicks bigint not null default 0 check (clicks >= 0),
  primary key (ad_id, day, placement)
);

-- how many counts one minute has taken, per ad and overall; the only record of "how often", and it holds no person
create table if not exists public.ad_rate_buckets (
  bucket text not null,
  minute timestamptz not null,
  n integer not null default 0,
  primary key (bucket, minute)
);

alter table public.ads enable row level security;
alter table public.ad_daily_counts enable row level security;
alter table public.ad_rate_buckets enable row level security;

revoke all on public.ads, public.ad_daily_counts, public.ad_rate_buckets from public, anon, authenticated;
grant select on public.ads, public.ad_daily_counts to authenticated;

drop policy if exists ads_admin_read on public.ads;
create policy ads_admin_read on public.ads for select to authenticated using (public.is_admin());
drop policy if exists ad_daily_counts_admin_read on public.ad_daily_counts;
create policy ad_daily_counts_admin_read on public.ad_daily_counts for select to authenticated using (public.is_admin());
-- ad_rate_buckets: no policy and no grant; only the functions below (which run as their owner) touch it

-- is this ad showing now: active, inside its dates, and under the cap that matters for what is being counted
create or replace function public.ad_is_live(a public.ads, p_kind text default 'impression') returns boolean
language sql stable security definer set search_path = public as $$
  select a.status = 'active'
    and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at > now())
    and (p_kind <> 'impression' or a.max_impressions is null or coalesce((select sum(c.impressions) from public.ad_daily_counts c where c.ad_id = a.ad_id), 0) < a.max_impressions)
    and (p_kind <> 'click' or a.max_clicks is null or coalesce((select sum(c.clicks) from public.ad_daily_counts c where c.ad_id = a.ad_id), 0) < a.max_clicks)
$$;

-- the ads the public may see: only those live now, only the fields a page needs, with the totals the choice of ad uses (click-through rate)
drop function if exists public.ads_public();
create or replace function public.ads_public() returns table (
  ad_id uuid, headline text, line text, button_label text, link text, image_url text, image_alt text, audience text, topics text[], placements text[], format text,
  priority integer, status text, starts_at timestamptz, ends_at timestamptz, max_impressions bigint, views bigint, clicks bigint)
language sql stable security definer set search_path = public as $$
  select a.ad_id, a.headline, a.line, a.button_label, a.link, a.image_url, a.image_alt, a.audience, a.topics, a.placements, a.format,
         a.priority, a.status, a.starts_at, a.ends_at, a.max_impressions,
         coalesce((select sum(c.impressions) from public.ad_daily_counts c where c.ad_id = a.ad_id), 0)::bigint,
         coalesce((select sum(c.clicks) from public.ad_daily_counts c where c.ad_id = a.ad_id), 0)::bigint
  from public.ads a
  where public.ad_is_live(a, 'impression')
  order by a.created_at, a.ad_id
  limit 100
$$;

-- administrators only: the views and clicks of every ad so far (nothing for anyone else)
create or replace function public.ad_totals() returns table (ad_id uuid, views bigint, clicks bigint)
language sql stable security definer set search_path = public as $$
  select c.ad_id, sum(c.impressions)::bigint, sum(c.clicks)::bigint from public.ad_daily_counts c where public.is_admin() group by c.ad_id
$$;

-- one view or one click. Returns 'counted', or why not: 'invalid' (unknown kind or place), 'ineligible' (not live now or over its cap), 'rate_limited'. Never raises, so a page is never disturbed.
create or replace function public.ad_count(p_ad uuid, p_kind text, p_placement text) returns text
language plpgsql security definer set search_path = public as $$
declare a public.ads; n_ad integer; n_all integer; lim_ad integer; lim_all integer; m timestamptz := date_trunc('minute', now());
begin
  if p_ad is null or p_kind is null or p_kind not in ('impression', 'click') or p_placement is null or not (p_placement = any (public.ad_known_placements())) then return 'invalid'; end if;
  select * into a from public.ads where ad_id = p_ad;
  if not found or not public.ad_is_live(a, p_kind) then return 'ineligible'; end if;
  lim_ad := case p_kind when 'click' then 30 else 240 end;
  lim_all := case p_kind when 'click' then 300 else 3000 end;
  insert into public.ad_rate_buckets(bucket, minute, n) values (p_ad::text || ':' || p_kind, m, 1)
    on conflict (bucket, minute) do update set n = public.ad_rate_buckets.n + 1 returning n into n_ad;
  insert into public.ad_rate_buckets(bucket, minute, n) values ('all:' || p_kind, m, 1)
    on conflict (bucket, minute) do update set n = public.ad_rate_buckets.n + 1 returning n into n_all;
  if random() < 0.01 then delete from public.ad_rate_buckets where minute < now() - interval '15 minutes'; end if;
  if n_ad > lim_ad or n_all > lim_all then return 'rate_limited'; end if;
  insert into public.ad_daily_counts(ad_id, day, placement, impressions, clicks)
    values (p_ad, (now() at time zone 'utc')::date, p_placement, case p_kind when 'impression' then 1 else 0 end, case p_kind when 'click' then 1 else 0 end)
    on conflict (ad_id, day, placement) do update set impressions = public.ad_daily_counts.impressions + excluded.impressions, clicks = public.ad_daily_counts.clicks + excluded.clicks;
  return 'counted';
end $$;

-- administrators only: create (no ad_id) or replace (with ad_id) an ad. Every rule is the table's own, so a bad value is refused by name (for example ads_link_check).
create or replace function public.ad_save(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare id uuid; tp text[]; pl text[];
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'ADS_ADMIN_ONLY'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'ADS_INVALID'; end if;
  tp := coalesce(array(select jsonb_array_elements_text(coalesce(p->'topics', '[]'::jsonb))), '{}');
  pl := coalesce(array(select jsonb_array_elements_text(coalesce(p->'placements', '[]'::jsonb))), '{}');
  if nullif(p->>'ad_id', '') is null then
    insert into public.ads(headline, line, button_label, link, image_url, image_alt, audience, topics, placements, format, priority, status, starts_at, ends_at, max_impressions, max_clicks, created_by)
    values (btrim(p->>'headline'), btrim(p->>'line'), btrim(p->>'button_label'), btrim(p->>'link'), nullif(btrim(p->>'image_url'), ''), nullif(btrim(p->>'image_alt'), ''), p->>'audience', tp, pl,
            coalesce(p->>'format', 'inline'), coalesce((p->>'priority')::integer, 50), coalesce(p->>'status', 'draft'),
            nullif(p->>'starts_at', '')::timestamptz, nullif(p->>'ends_at', '')::timestamptz, nullif(p->>'max_impressions', '')::bigint, nullif(p->>'max_clicks', '')::bigint, auth.uid())
    returning ad_id into id;
  else
    update public.ads set headline = btrim(p->>'headline'), line = btrim(p->>'line'), button_label = btrim(p->>'button_label'), link = btrim(p->>'link'), image_url = nullif(btrim(p->>'image_url'), ''), image_alt = nullif(btrim(p->>'image_alt'), ''),
      audience = p->>'audience', topics = tp, placements = pl, format = coalesce(p->>'format', 'inline'), priority = coalesce((p->>'priority')::integer, 50), status = coalesce(p->>'status', status),
      starts_at = nullif(p->>'starts_at', '')::timestamptz, ends_at = nullif(p->>'ends_at', '')::timestamptz,
      max_impressions = nullif(p->>'max_impressions', '')::bigint, max_clicks = nullif(p->>'max_clicks', '')::bigint, updated_at = now()
    where ad_id = (p->>'ad_id')::uuid returning ad_id into id;
    if id is null then raise exception 'ADS_NOT_FOUND'; end if;
  end if;
  return id;
end $$;

create or replace function public.ad_set_status(p_ad uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'ADS_ADMIN_ONLY'; end if;
  update public.ads set status = p_status, updated_at = now() where ad_id = p_ad;
  if not found then raise exception 'ADS_NOT_FOUND'; end if;
end $$;

create or replace function public.ad_delete(p_ad uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'ADS_ADMIN_ONLY'; end if;
  delete from public.ads where ad_id = p_ad;
  if not found then raise exception 'ADS_NOT_FOUND'; end if;
end $$;

-- the helper functions are for the table's own checks, which run as the owner inside the functions below: nobody else needs to call them
revoke all on function public.ad_known_topics(), public.ad_known_placements(), public.ad_link_ok(text), public.ad_wording_ok(text) from public, anon, authenticated;
revoke all on function public.ad_is_live(public.ads, text) from public, anon, authenticated;
revoke all on function public.ad_totals(), public.ads_public(), public.ad_count(uuid, text, text), public.ad_save(jsonb), public.ad_set_status(uuid, text), public.ad_delete(uuid) from public, anon, authenticated;
grant execute on function public.ads_public(), public.ad_count(uuid, text, text) to anon, authenticated;
grant execute on function public.ad_save(jsonb), public.ad_set_status(uuid, text), public.ad_delete(uuid), public.ad_totals() to authenticated;

-- the first drafts. Nothing shows until an administrator makes one active.
insert into public.ads(headline, line, button_label, link, audience, topics, format, priority, status)
select v.headline, v.line, v.button_label, v.link, v.audience, v.topics, v.format, v.priority, 'draft'
from (values
  ('Probation Blueprint', 'A free course on finding your feet in the first months of a new job.', 'Take your free course', '/get-started', 'candidate', array['home', 'platform', 'learning', 'careers']::text[], 'both', 60),
  ('AI-Ready Behaviors', 'Free practice in the everyday behaviors that matter when you work alongside AI.', 'Go and rehearse', '/get-started', 'candidate', array['home', 'platform', 'learning']::text[], 'both', 55),
  ('Evidence beyond the interview', 'A Behavioral Evidence Report records how a person responded in realistic workplace situations, observed by an experienced professional.', 'See how it works', '/employers', 'employer', array['home', 'employers', 'trust']::text[], 'both', 60),
  ('Reports candidates choose to share', 'Participants control their reports. Hiring decisions stay with you.', 'Learn more for employers', '/employers', 'employer', array['employers', 'trust', 'schools']::text[], 'inline', 50)
) as v(headline, line, button_label, link, audience, topics, format, priority)
where not exists (select 1 from public.ads a where a.headline = v.headline);

notify pgrst, 'reload schema';

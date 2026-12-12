-- Site content: an administrator changes the wording, images, links and visible sections of the public pages without a developer.
--
-- Three tables. `site_content` holds what the public sees (readable by anyone, writable only through the functions below). `site_content_draft` holds an administrator's unpublished
-- edits (administrators only). `site_content_history` is the append-only record of every publish, revert and restore, so any change can be undone.
-- Nothing here changes the page code: the page ships with its own wording, and a published row replaces one piece of it, identified by the original wording, address or section.
-- Rollback: docs/day1/evidence/rollback_site_content.sql.

create table if not exists public.site_content (
  page_path text not null check (page_path ~ '^/[a-z0-9/_-]*$'),
  content_key text not null check (content_key ~ '^[tils]:[a-z0-9:_-]{1,80}$'),
  kind text not null check (kind in ('text', 'image', 'link', 'hide')),
  original text not null,
  value text not null,
  published_by uuid,
  published_at timestamptz not null default now(),
  primary key (page_path, content_key)
);

create table if not exists public.site_content_draft (
  page_path text not null check (page_path ~ '^/[a-z0-9/_-]*$'),
  content_key text not null check (content_key ~ '^[tils]:[a-z0-9:_-]{1,80}$'),
  kind text not null check (kind in ('text', 'image', 'link', 'hide')),
  original text not null,
  value text not null,
  revert boolean not null default false,   -- true: publishing removes the published change and the page goes back to its own wording
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (page_path, content_key)
);

create table if not exists public.site_content_history (
  history_id bigserial primary key,
  page_path text not null,
  content_key text not null,
  kind text not null,
  original text not null,
  value text,                               -- null: the page went back to its own wording
  action text not null check (action in ('publish', 'revert', 'restore')),
  actor uuid,
  created_at timestamptz not null default now()
);

drop trigger if exists t3a_append_only on public.site_content_history;
create trigger t3a_append_only before update or delete on public.site_content_history for each row execute function public.t3a_deny_mutation();

alter table public.site_content enable row level security;
alter table public.site_content_draft enable row level security;
alter table public.site_content_history enable row level security;

revoke all on public.site_content, public.site_content_draft, public.site_content_history from anon, authenticated;
revoke all on sequence public.site_content_history_history_id_seq from anon, authenticated;
grant select on public.site_content to anon, authenticated;
grant select on public.site_content_draft, public.site_content_history to authenticated;

drop policy if exists site_content_read on public.site_content;
create policy site_content_read on public.site_content for select to anon, authenticated using (true);
drop policy if exists site_content_draft_admin_read on public.site_content_draft;
create policy site_content_draft_admin_read on public.site_content_draft for select to authenticated using (public.is_admin());
drop policy if exists site_content_history_admin_read on public.site_content_history;
create policy site_content_history_admin_read on public.site_content_history for select to authenticated using (public.is_admin());

-- the house rules for wording, enforced where nobody can talk past them: the retired product name, the retired validation phrase, and the non-American spelling of Behavioral
create or replace function public.site_content_check(p_kind text, p_value text) returns void
language plpgsql immutable set search_path = public as $$
begin
  if p_kind not in ('text', 'image', 'link', 'hide') then raise exception 'SITE_CONTENT_KIND_UNKNOWN'; end if;
  if p_value is null or length(p_value) > 4000 then raise exception 'SITE_CONTENT_VALUE_TOO_LONG'; end if;
  if p_kind = 'text' and p_value ~* '(skill[[:space:]]+passport|mentor-gated|behavioural)' then raise exception 'SITE_CONTENT_WORDING_REFUSED'; end if;
  if p_kind = 'link' and p_value !~* '^(https://|http://|mailto:|tel:|/|#)' then raise exception 'SITE_CONTENT_LINK_REFUSED'; end if;
  if p_kind = 'image' and p_value !~* '^(https://|/)' then raise exception 'SITE_CONTENT_IMAGE_REFUSED'; end if;
  if p_kind = 'hide' and p_value <> 'hidden' then raise exception 'SITE_CONTENT_VALUE_REFUSED'; end if;
end $$;

create or replace function public.site_content_save_draft(p_page text, p_key text, p_kind text, p_original text, p_value text, p_revert boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'SITE_CONTENT_ADMIN_ONLY'; end if;
  if not p_revert then perform public.site_content_check(p_kind, p_value); end if;
  insert into public.site_content_draft(page_path, content_key, kind, original, value, revert, updated_by, updated_at)
  values (p_page, p_key, p_kind, left(p_original, 4000), coalesce(p_value, ''), p_revert, auth.uid(), now())
  on conflict (page_path, content_key) do update set kind = excluded.kind, original = excluded.original, value = excluded.value, revert = excluded.revert, updated_by = excluded.updated_by, updated_at = now();
end $$;

create or replace function public.site_content_discard(p_page text, p_key text default null) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.is_admin() then raise exception 'SITE_CONTENT_ADMIN_ONLY'; end if;
  with d as (delete from public.site_content_draft where page_path = p_page and (p_key is null or content_key = p_key) returning 1) select count(*) into n from d;
  return n;
end $$;

-- publishes the drafts of one page (or of every page when none is named); returns how many changes went live
create or replace function public.site_content_publish(p_page text default null) returns integer
language plpgsql security definer set search_path = public as $$
declare d record; n integer := 0;
begin
  if not public.is_admin() then raise exception 'SITE_CONTENT_ADMIN_ONLY'; end if;
  for d in select * from public.site_content_draft where p_page is null or page_path = p_page order by page_path, content_key loop
    if d.revert then
      delete from public.site_content where page_path = d.page_path and content_key = d.content_key;
      insert into public.site_content_history(page_path, content_key, kind, original, value, action, actor) values (d.page_path, d.content_key, d.kind, d.original, null, 'revert', auth.uid());
    else
      perform public.site_content_check(d.kind, d.value);
      insert into public.site_content(page_path, content_key, kind, original, value, published_by, published_at) values (d.page_path, d.content_key, d.kind, d.original, d.value, auth.uid(), now())
        on conflict (page_path, content_key) do update set kind = excluded.kind, original = excluded.original, value = excluded.value, published_by = excluded.published_by, published_at = now();
      insert into public.site_content_history(page_path, content_key, kind, original, value, action, actor) values (d.page_path, d.content_key, d.kind, d.original, d.value, 'publish', auth.uid());
    end if;
    delete from public.site_content_draft where page_path = d.page_path and content_key = d.content_key;
    n := n + 1;
  end loop;
  return n;
end $$;

-- puts a past version live again (or, if that version was a revert, takes the change off again); recorded as a restore
create or replace function public.site_content_restore(p_history_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare h public.site_content_history;
begin
  if not public.is_admin() then raise exception 'SITE_CONTENT_ADMIN_ONLY'; end if;
  select * into h from public.site_content_history where history_id = p_history_id;
  if not found then raise exception 'SITE_CONTENT_HISTORY_NOT_FOUND'; end if;
  if h.value is null then
    delete from public.site_content where page_path = h.page_path and content_key = h.content_key;
  else
    perform public.site_content_check(h.kind, h.value);
    insert into public.site_content(page_path, content_key, kind, original, value, published_by, published_at) values (h.page_path, h.content_key, h.kind, h.original, h.value, auth.uid(), now())
      on conflict (page_path, content_key) do update set kind = excluded.kind, original = excluded.original, value = excluded.value, published_by = excluded.published_by, published_at = now();
  end if;
  insert into public.site_content_history(page_path, content_key, kind, original, value, action, actor) values (h.page_path, h.content_key, h.kind, h.original, h.value, 'restore', auth.uid());
end $$;

-- takes one published change off the page at once (the page goes back to its own wording), without touching anyone's other drafts; recorded as a revert
create or replace function public.site_content_unpublish(p_page text, p_key text) returns void
language plpgsql security definer set search_path = public as $$
declare r public.site_content;
begin
  if not public.is_admin() then raise exception 'SITE_CONTENT_ADMIN_ONLY'; end if;
  select * into r from public.site_content where page_path = p_page and content_key = p_key;
  if not found then return; end if;
  delete from public.site_content where page_path = p_page and content_key = p_key;
  insert into public.site_content_history(page_path, content_key, kind, original, value, action, actor) values (r.page_path, r.content_key, r.kind, r.original, null, 'revert', auth.uid());
end $$;

revoke all on function public.site_content_save_draft(text, text, text, text, text, boolean), public.site_content_discard(text, text), public.site_content_publish(text), public.site_content_restore(bigint), public.site_content_unpublish(text, text), public.site_content_check(text, text) from public, anon;
grant execute on function public.site_content_save_draft(text, text, text, text, text, boolean), public.site_content_discard(text, text), public.site_content_publish(text), public.site_content_restore(bigint), public.site_content_unpublish(text, text) to authenticated;

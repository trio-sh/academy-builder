-- Rollback for 20270257000000_site_content.sql: removes the editable-site-content tables and functions. The public pages then show their own wording again (the page code never depended on the rows).
drop function if exists public.site_content_unpublish(text, text);
drop function if exists public.site_content_restore(bigint);
drop function if exists public.site_content_publish(text);
drop function if exists public.site_content_discard(text, text);
drop function if exists public.site_content_save_draft(text, text, text, text, text, boolean);
drop function if exists public.site_content_check(text, text);
drop table if exists public.site_content_history;
drop table if exists public.site_content_draft;
drop table if exists public.site_content;

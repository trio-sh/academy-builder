-- Rollback for 20270258000000_site_media.sql: removes the site-media policies. Pictures already uploaded stay in the bucket (remove them from the bucket in the dashboard if they are no longer wanted),
-- and any page change that points at one keeps working until it is taken off in the Site content desk.
drop policy if exists site_media_admin_remove on storage.objects;
drop policy if exists site_media_admin_list on storage.objects;
drop policy if exists site_media_admin_add on storage.objects;
-- the bucket itself is removed only when it is empty (Supabase refuses otherwise)
delete from storage.buckets where id = 'site-media' and not exists (select 1 from storage.objects where bucket_id = 'site-media');

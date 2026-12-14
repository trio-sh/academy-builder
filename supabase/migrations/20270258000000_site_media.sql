-- Site media: an administrator uploads pictures for the public pages (the site editor, migration 20270257) instead of pasting an address.
--
-- One public bucket, `site-media`: anyone may view a picture by its address (the pages need that), only an administrator may add or remove one, nobody may overwrite one.
-- Only still pictures of the four ordinary kinds, up to 5 MB (vector files are left out on purpose: they can carry script). Names are flat and plain, so a name cannot reach another folder
-- or another bucket. Rollback: docs/day1/evidence/rollback_site_media.sql.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('site-media', 'site-media', true, 5242880, array['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

drop policy if exists site_media_admin_add on storage.objects;
create policy site_media_admin_add on storage.objects for insert to authenticated
  with check (bucket_id = 'site-media' and public.is_admin() and name ~* '^[a-z0-9][a-z0-9._-]{0,120}\.(jpe?g|png|gif|webp)$');

drop policy if exists site_media_admin_list on storage.objects;
create policy site_media_admin_list on storage.objects for select to authenticated
  using (bucket_id = 'site-media' and public.is_admin());

drop policy if exists site_media_admin_remove on storage.objects;
create policy site_media_admin_remove on storage.objects for delete to authenticated
  using (bucket_id = 'site-media' and public.is_admin());

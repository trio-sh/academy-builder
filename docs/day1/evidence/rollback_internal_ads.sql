-- Rollback for 20270269000000_internal_ads.sql: removes the internal ads system (the ads, their counts, the rate-limit table and every function). Views and clicks already counted are lost with the tables.
-- Pictures an administrator uploaded for ads sit in the site-media bucket and stay there (remove them in the site editor or the dashboard if they are no longer wanted).
drop function if exists public.ad_delete(uuid);
drop function if exists public.ad_set_status(uuid, text);
drop function if exists public.ad_save(jsonb);
drop function if exists public.ad_totals();
drop function if exists public.ad_count(uuid, text, text);
drop function if exists public.ads_public();
drop function if exists public.ad_is_live(public.ads, text);
drop table if exists public.ad_daily_counts;
drop table if exists public.ad_rate_buckets;
drop table if exists public.ads;
drop function if exists public.ad_wording_ok(text);
drop function if exists public.ad_link_ok(text);
drop function if exists public.ad_known_placements();
drop function if exists public.ad_known_topics();
notify pgrst, 'reload schema';

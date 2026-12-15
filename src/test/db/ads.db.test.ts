/**
 * Internal ads (migration 20270269): the public reads only the ads that are live now and adds one view or click through a narrow function; only an administrator manages ads; nobody writes a table
 * directly; counting is limited, only for a live ad, only for a known place, and writes nothing else; the table's own rules refuse unsafe links, pictures without a description, wrong dates and retired wording.
 * Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, connect, mkParticipant } from "./helpers";
import { adWordingOk, isSafeAdLink } from "../../lib/ads/link";
import { PLACEMENTS, TOPICS } from "../../lib/ads/topics";

let c: pg.Client; let seq = 0;
let ADM: string, EMP: string, CAND: string;
const tag = () => `ad-${++seq}`;
const sqlLit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const anon = (sql: string) => asRole(c, "anon", null, sql);
const base = (o: Record<string, unknown> = {}) => ({ headline: "Ads test headline", line: "A short line for the ad test.", button_label: "Go and see", link: "/platform", audience: "both", topics: ["home"], placements: [], format: "inline", priority: 50, status: "active", ...o });
const save = (u: string | null, o: Record<string, unknown>, role = "authenticated") => as(u, `select public.ad_save(${sqlLit(JSON.stringify(o))}::jsonb) r`, role);
const mk = async (o: Record<string, unknown> = {}) => { const r = await save(ADM, base(o)); if (r.msg !== "ok") throw new Error(r.msg); return r.r as string; };
const count = (id: string | null, kind: string, placement: string, role = "anon", u: string | null = null) => as(u, `select public.ad_count(${id ? sqlLit(id) : "null"}, ${sqlLit(kind)}, ${sqlLit(placement)}) r`, role);
const totals = async (id: string) => (await c.query(`select coalesce(sum(impressions),0)::int i, coalesce(sum(clicks),0)::int k from public.ad_daily_counts where ad_id = '${id}'`)).rows[0] as { i: number; k: number };
const live = async (role = "anon", u: string | null = null) => { const r = await as(u, `select coalesce(jsonb_agg(ad_id), '[]'::jsonb) r from public.ads_public()`, role); if (r.msg !== "ok") throw new Error(r.msg); return r.r as string[]; };
const clearBuckets = () => c.query(`delete from public.ad_rate_buckets`);
/** the rate limit works in whole minutes: do not start a run of calls in the last seconds of one */
const freshMinute = async () => { const s = new Date().getSeconds(); if (s >= 54) await new Promise((r) => setTimeout(r, (61 - s) * 1000)); await clearBuckets(); };
const made: string[] = [];
const mkk = async (o: Record<string, unknown> = {}) => { const id = await mk(o); made.push(id); return id; };

beforeAll(async () => {
  c = await connect();
  await c.query(readFileSync(new URL("../../../supabase/migrations/20270269000000_internal_ads.sql", import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); EMP = await mkParticipant(c, tag(), "employer"); CAND = await mkParticipant(c, tag());
});
afterAll(async () => { if (made.length) await c.query(`delete from public.ads where ad_id = any($1::uuid[])`, [made]); await clearBuckets(); await c.end(); });

describe("the tables", () => {
  it("have row level security on, and no table is open to the public", async () => {
    const r = await c.query(`select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relname in ('ads', 'ad_daily_counts', 'ad_rate_buckets') order by 1`);
    expect(r.rows).toEqual([{ relname: "ad_daily_counts", relrowsecurity: true }, { relname: "ad_rate_buckets", relrowsecurity: true }, { relname: "ads", relrowsecurity: true }]);
    for (const t of ["ads", "ad_daily_counts", "ad_rate_buckets"]) expect((await anon(`select count(*) from public.${t}`)).msg, t).toMatch(/permission denied/);
  });
  it("cannot be written directly by anyone, an administrator included", async () => {
    const id = await mkk();
    for (const [who, role] of [[ADM, "authenticated"], [CAND, "authenticated"], [null, "anon"]] as const) {
      for (const sql of [
        `insert into public.ads(headline, line, button_label, link, audience) values ('Direct insert', 'A direct insert line.', 'Go', '/platform', 'both')`,
        `update public.ads set priority = 99 where ad_id = '${id}'`, `delete from public.ads where ad_id = '${id}'`,
        `insert into public.ad_daily_counts(ad_id, day, placement, impressions) values ('${id}', current_date, 'home-end', 5)`,
        `update public.ad_daily_counts set impressions = 1000`, `delete from public.ad_daily_counts`,
        `insert into public.ad_rate_buckets(bucket, minute, n) values ('x', now(), 1)`, `delete from public.ad_rate_buckets`,
      ]) expect((await as(who, sql, role)).msg, `${role} ${sql}`).toMatch(/permission denied/);
    }
    expect((await c.query(`select priority from public.ads where ad_id = '${id}'`)).rows[0].priority).toBe(50);
  });
  it("are readable by an administrator only (a candidate and an employer see no row, the public gets an error)", async () => {
    const id = await mkk(); await count(id, "impression", "home-end");
    const seen = async (u: string | null, t: string, role = "authenticated") => { const r = await as(u, `select count(*)::int r from public.${t}`, role); return r.msg === "ok" ? r.r : -1; };
    expect(await seen(ADM, "ads")).toBeGreaterThan(0); expect(await seen(ADM, "ad_daily_counts")).toBeGreaterThan(0);
    for (const u of [CAND, EMP]) { expect(await seen(u, "ads"), "ads").toBe(0); expect(await seen(u, "ad_daily_counts"), "counts").toBe(0); expect(await seen(u, "ad_rate_buckets"), "buckets").toBe(-1); }
    expect(await seen(ADM, "ad_rate_buckets")).toBe(-1);
  });
});

describe("who may call what", () => {
  it("the public may read live ads and add a count; only signed-in administrators manage ads", async () => {
    const id = await mkk();
    expect((await anon(`select count(*) from public.ads_public()`)).msg).toBe("ok");
    expect((await count(id, "impression", "home-end")).msg).toBe("ok");
    for (const sql of [`select public.ad_save('{}'::jsonb)`, `select public.ad_set_status('${id}', 'paused')`, `select public.ad_delete('${id}')`]) expect((await anon(sql)).msg, sql).toMatch(/permission denied/);
    for (const u of [CAND, EMP]) for (const sql of [`select public.ad_save(${sqlLit(JSON.stringify(base()))}::jsonb)`, `select public.ad_set_status('${id}', 'paused')`, `select public.ad_delete('${id}')`]) expect((await as(u, sql)).msg, sql).toContain("ADS_ADMIN_ONLY");
    expect((await c.query(`select status from public.ads where ad_id = '${id}'`)).rows[0].status).toBe("active");
    expect((await anon(`select public.ad_is_live((select a from public.ads a limit 1), 'impression')`)).msg).toMatch(/permission denied/);
    expect((await anon(`select public.ad_known_topics()`)).msg).toMatch(/permission denied/);
  });
});

describe("what the public reads", () => {
  it("is only what is live now: active, started, not ended, under its cap; nothing in draft or paused", async () => {
    const day = 86400e3;
    const shown = await mkk({ headline: "Live now" });
    const windowed = await mkk({ headline: "Live in its window", starts_at: new Date(Date.now() - day).toISOString(), ends_at: new Date(Date.now() + day).toISOString() });
    const draft = await mkk({ status: "draft" }), paused = await mkk({ status: "paused" });
    const future = await mkk({ starts_at: new Date(Date.now() + day).toISOString() });
    const expired = await mkk({ starts_at: new Date(Date.now() - 3 * day).toISOString(), ends_at: new Date(Date.now() - day).toISOString() });
    const capped = await mkk({ max_impressions: 2 });
    expect((await count(capped, "impression", "home-end")).r).toBe("counted"); expect(await live()).toContain(capped);
    expect((await count(capped, "impression", "home-end")).r).toBe("counted");
    const ids = await live();
    expect(ids).toEqual(expect.arrayContaining([shown, windowed]));
    for (const hidden of [draft, paused, future, expired, capped]) expect(ids, hidden).not.toContain(hidden);
    expect(await live("authenticated", CAND)).toEqual(ids);                // signed in or not, the same
  });
  it("carries the fields a page needs and nothing that belongs to the administrator", async () => {
    await mkk();
    const r = await as(null, `select to_jsonb(p) r from public.ads_public() p limit 1`, "anon");
    expect(Object.keys(r.r as object).sort()).toEqual(["ad_id", "audience", "button_label", "clicks", "ends_at", "format", "headline", "image_alt", "image_url", "line", "link", "max_impressions", "placements", "priority", "starts_at", "status", "topics", "views"]);
    expect((r.r as { status: string }).status).toBe("active");
  });
  it("the totals it carries follow the counts", async () => {
    const id = await mkk(); await count(id, "impression", "home-end"); await count(id, "impression", "platform-end"); await count(id, "click", "home-end");
    const r = await anon(`select to_jsonb(p) r from public.ads_public() p where p.ad_id = '${id}'`);
    expect([(r.r as any).views, (r.r as any).clicks]).toEqual([2, 1]);
  });
});

describe("counting", () => {
  it("adds one view or one click for the ad and the place, per day, and nothing else", async () => {
    await freshMinute();
    const id = await mkk();
    const before = (await c.query(`select (select count(*) from public.ads)::int a, (select count(*) from public.profiles)::int p`)).rows[0];
    for (let i = 0; i < 3; i++) expect((await count(id, "impression", "home-end")).r).toBe("counted");
    expect((await count(id, "impression", "popup")).r).toBe("counted"); expect((await count(id, "click", "home-end")).r).toBe("counted");
    expect(await totals(id)).toEqual({ i: 4, k: 1 });
    const rows = (await c.query(`select placement, impressions::int i, clicks::int k, day = (now() at time zone 'utc')::date today from public.ad_daily_counts where ad_id = '${id}' order by placement`)).rows;
    expect(rows).toEqual([{ placement: "home-end", i: 3, k: 1, today: true }, { placement: "popup", i: 1, k: 0, today: true }]);
    expect((await c.query(`select (select count(*) from public.ads)::int a, (select count(*) from public.profiles)::int p`)).rows[0]).toEqual(before);
  });
  it("works for a signed-in person too, and keeps no person: the rows carry no identity", async () => {
    const id = await mkk(); expect((await count(id, "impression", "home-end", "authenticated", CAND)).r).toBe("counted");
    expect((await c.query(`select column_name from information_schema.columns where table_name in ('ad_daily_counts', 'ad_rate_buckets') order by 1`)).rows.map((x) => x.column_name))
      .toEqual(["ad_id", "bucket", "clicks", "day", "impressions", "minute", "n", "placement"]);
  });
  it("refuses an unknown kind, an unknown or odd place, or an unknown ad, and writes nothing", async () => {
    await freshMinute();
    const id = await mkk(); const rows = async () => Number((await c.query(`select count(*) n from public.ad_daily_counts`)).rows[0].n);
    const n = await rows();
    for (const [kind, place] of [["view", "home-end"], ["impression; drop table ads", "home-end"], ["", "home-end"], ["impression", "not-a-place"], ["impression", "home-end'; --"], ["click", ""], ["click", "x".repeat(300)]])
      expect((await count(id, kind, place)).r, `${kind} ${place}`).toBe("invalid");
    expect((await as(null, `select public.ad_count(null, 'impression', 'home-end') r`, "anon")).r).toBe("invalid");
    expect((await as(null, `select public.ad_count('${id}', null, 'home-end') r`, "anon")).r).toBe("invalid");
    expect((await count("00000000-0000-0000-0000-000000000000", "impression", "home-end")).r).toBe("ineligible");
    expect(await rows()).toBe(n); expect((await c.query(`select count(*)::int n from public.ads where ad_id = '${id}'`)).rows[0].n).toBe(1);
  });
  it("counts only for an ad that is live: not a draft, a paused ad, one not yet started, or one that has ended", async () => {
    await freshMinute();
    const day = 86400e3;
    const ids = [await mkk({ status: "draft" }), await mkk({ status: "paused" }), await mkk({ starts_at: new Date(Date.now() + day).toISOString() }), await mkk({ starts_at: new Date(Date.now() - 3 * day).toISOString(), ends_at: new Date(Date.now() - day).toISOString() })];
    for (const id of ids) for (const kind of ["impression", "click"]) { expect((await count(id, kind, "home-end")).r, `${id} ${kind}`).toBe("ineligible"); expect(await totals(id)).toEqual({ i: 0, k: 0 }); }
  });
  it("stops views at the impression cap and clicks at the click cap, each separately", async () => {
    await freshMinute();
    const id = await mkk({ max_impressions: 3, max_clicks: 2 });
    for (let i = 0; i < 3; i++) expect((await count(id, "impression", "home-end")).r).toBe("counted");
    expect((await count(id, "impression", "home-end")).r).toBe("ineligible");
    expect((await count(id, "click", "home-end")).r).toBe("counted"); expect((await count(id, "click", "home-end")).r).toBe("counted"); expect((await count(id, "click", "home-end")).r).toBe("ineligible");
    expect(await totals(id)).toEqual({ i: 3, k: 2 });
  });
  it("pausing an ad stops its counting at once, and making it active again starts it", async () => {
    await freshMinute();
    const id = await mkk(); expect((await count(id, "impression", "home-end")).r).toBe("counted");
    expect((await as(ADM, `select public.ad_set_status('${id}', 'paused')`)).msg).toBe("ok"); expect((await count(id, "impression", "home-end")).r).toBe("ineligible");
    await as(ADM, `select public.ad_set_status('${id}', 'active')`); expect((await count(id, "impression", "home-end")).r).toBe("counted"); expect(await totals(id)).toEqual({ i: 2, k: 0 });
  });
});

describe("the limits on counting", () => {
  it("one ad takes at most 30 clicks and 240 views a minute; the rest are refused and not counted; another ad is not held back", async () => {
    await freshMinute();
    const id = await mkk(), other = await mkk();
    const got: string[] = [];
    for (let i = 0; i < 32; i++) got.push((await count(id, "click", "home-end")).r);
    expect(got.filter((x) => x === "counted").length).toBe(30); expect(got.slice(30)).toEqual(["rate_limited", "rate_limited"]); expect((await totals(id)).k).toBe(30);
    expect((await count(other, "click", "home-end")).r).toBe("counted");
    let counted = 0, limited = 0;
    for (let i = 0; i < 242; i++) { const r = (await count(id, "impression", "home-end")).r; if (r === "counted") counted++; else if (r === "rate_limited") limited++; }
    expect([counted, limited]).toEqual([240, 2]);
  }, 120000);
  it("the whole site takes at most 300 clicks a minute", async () => {
    await freshMinute();
    const ids: string[] = []; for (let i = 0; i < 11; i++) ids.push(await mkk());
    let counted = 0;
    for (const id of ids) for (let i = 0; i < 30; i++) if ((await count(id, "click", "home-end")).r === "counted") counted++;
    expect(counted).toBe(300);
    expect((await count(await mkk(), "click", "home-end")).r).toBe("rate_limited");
  }, 120000);
  it("the limit is for a minute: the next minute counts again", async () => {
    await freshMinute();
    const id = await mkk(); for (let i = 0; i < 31; i++) await count(id, "click", "home-end");
    expect((await count(id, "click", "home-end")).r).toBe("rate_limited");
    await c.query(`update public.ad_rate_buckets set minute = minute - interval '1 minute'`);
    expect((await count(id, "click", "home-end")).r).toBe("counted");
  });
});

describe("the totals an administrator reads", () => {
  it("are the views and clicks of every ad for an administrator, and nothing for anyone else", async () => {
    await freshMinute();
    const id = await mkk(); await count(id, "impression", "home-end"); await count(id, "impression", "popup"); await count(id, "click", "popup");
    const own = async (u: string) => (await as(u, `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) r from public.ad_totals() t where ad_id = '${id}'`)).r as { views: number; clicks: number }[];
    expect(await own(ADM)).toEqual([{ ad_id: id, views: 2, clicks: 1 }]);
    expect(await own(CAND)).toEqual([]); expect(await own(EMP)).toEqual([]);
    expect((await anon(`select * from public.ad_totals()`)).msg).toMatch(/permission denied/);
  });
});

describe("administrators manage ads", () => {
  it("create, change, pause, activate and delete (deleting takes its counts with it)", async () => {
    await freshMinute();
    const id = (await save(ADM, base({ headline: "First wording", status: "draft" }))).r as string; made.push(id);
    expect((await c.query(`select status, created_by from public.ads where ad_id = '${id}'`)).rows[0]).toEqual({ status: "draft", created_by: ADM });
    expect(await live()).not.toContain(id);
    expect((await save(ADM, { ...base({ headline: "Second wording", status: "active", priority: 80 }), ad_id: id })).r).toBe(id);
    expect((await c.query(`select headline, priority, status from public.ads where ad_id = '${id}'`)).rows[0]).toEqual({ headline: "Second wording", priority: 80, status: "active" });
    expect(await live()).toContain(id);
    await count(id, "impression", "home-end");
    await as(ADM, `select public.ad_set_status('${id}', 'paused')`); expect(await live()).not.toContain(id);
    expect((await as(ADM, `select public.ad_set_status('${id}', 'archived')`)).msg).toContain("ads_status_check");
    expect((await as(ADM, `select public.ad_set_status('00000000-0000-0000-0000-000000000000', 'paused')`)).msg).toContain("ADS_NOT_FOUND");
    expect((await save(ADM, { ...base(), ad_id: "00000000-0000-0000-0000-000000000000" })).msg).toContain("ADS_NOT_FOUND");
    expect((await as(ADM, `select public.ad_delete('${id}')`)).msg).toBe("ok");
    expect((await c.query(`select (select count(*) from public.ads where ad_id = '${id}')::int a, (select count(*) from public.ad_daily_counts where ad_id = '${id}')::int c`)).rows[0]).toEqual({ a: 0, c: 0 });
    expect((await as(ADM, `select public.ad_delete('${id}')`)).msg).toContain("ADS_NOT_FOUND");
  });
  it("the administrator sees every ad and its counts, drafts included", async () => {
    const id = await mkk({ status: "draft" }); const r = await as(ADM, `select count(*)::int r from public.ads where ad_id = '${id}'`); expect(r.r).toBe(1);
  });
  it("trims the text it stores and keeps a picture with its description", async () => {
    const id = await mkk({ headline: "  Trimmed headline  ", image_url: "https://example.com/a.png", image_alt: "A small picture" });
    expect((await c.query(`select headline, image_url, image_alt from public.ads where ad_id = '${id}'`)).rows[0]).toEqual({ headline: "Trimmed headline", image_url: "https://example.com/a.png", image_alt: "A small picture" });
  });
});

describe("the table's own rules", () => {
  const refused = async (o: Record<string, unknown>, constraint?: string) => { const r = await save(ADM, base(o)); expect(r.msg, JSON.stringify(o)).not.toBe("ok"); if (constraint) expect(r.msg, JSON.stringify(o)).toContain(constraint); };
  it("refuses a link that is not an internal path or an https address", async () => {
    for (const link of ["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "http://example.com/", "//evil.example.com/", "/\\evil.example.com", "https://localhost/", "https://user@example.com/", "https://example.com\\@evil.com", "mailto:hello@the3rdacademy.com", "tel:+15555550100", "ftp://example.com/", "platform", "", "https://", "/a b", "/<script>", "https://exa mple.com", "/../etc/passwd"])
      await refused({ link }, "ads_link_check");
  });
  it("accepts an internal path and an https address", async () => {
    for (const link of ["/platform", "/", "/blog/some-post?x=1#top", "https://example.com/", "https://www.example.co.uk/a/b?c=d#e", "https://example.com:8443/x"]) { const r = await save(ADM, base({ link })); expect(r.msg, link).toBe("ok"); made.push(r.r as string); }
  });
  it("refuses a picture address that is not safe, and a picture without a description", async () => {
    await refused({ image_url: "javascript:alert(1)", image_alt: "x" }, "ads_image_url_check"); await refused({ image_url: "http://example.com/a.png", image_alt: "x" }, "ads_image_url_check");
    await refused({ image_url: "https://example.com/a.png" }, "ads_image_needs_alt_check"); await refused({ image_url: "https://example.com/a.png", image_alt: "   " }, "ads_image_needs_alt_check");
  });
  it("refuses wrong dates, caps, priority, side, format, status, topics, places and length", async () => {
    const t = "2027-03-01T00:00:00Z";
    await refused({ starts_at: t, ends_at: t }, "ads_dates_check"); await refused({ starts_at: "2027-03-02T00:00:00Z", ends_at: t }, "ads_dates_check");
    await refused({ max_impressions: 0 }); await refused({ max_clicks: -1 });
    await refused({ priority: 101 }, "priority"); await refused({ priority: -1 }, "priority");
    await refused({ audience: "everyone" }, "audience"); await refused({ format: "fullscreen" }, "format"); await refused({ status: "archived" }, "status");
    await refused({ topics: ["cooking"] }, "topics"); await refused({ placements: ["checkout"] }, "placements");
    await refused({ headline: "ab" }, "headline"); await refused({ headline: "x".repeat(71) }, "headline"); await refused({ line: "x".repeat(141) }, "line"); await refused({ button_label: "x".repeat(29) }, "button_label"); await refused({ button_label: "" });
  });
  it("refuses markup and the retired wording", async () => {
    await refused({ headline: "A <b>bold</b> headline" }); await refused({ line: "Look at <script>x</script> this" });
    await refused({ headline: "Your Skill Passport is here" }); await refused({ line: "A mentor-gated course for you." }); await refused({ line: "Your behaviou" + "ral report is ready" });
  });
});

describe("the page and the database agree", () => {
  const samples = ["/platform", "/", "/a/b?c=d#e", "https://example.com/", "https://example.com:8443/x?y#z", "javascript:alert(1)", "data:text/html,x", "//evil.example.com/", "/\\evil", "http://example.com/", "https://localhost/", "https://user@example.com/", "mailto:a@b.co", "", "/a b", "/<x>", "/../x", "https://exa_mple.com/", "https://-bad.example.com/", "https://example.com/a b", "/a%20b", "https://example.com/\"", "/" + "a".repeat(499), "/" + "a".repeat(500)];
  it("the link rule gives the same answer for every sample", async () => {
    for (const s of samples) expect((await c.query(`select public.ad_link_ok($1) r`, [s])).rows[0].r, JSON.stringify(s)).toBe(isSafeAdLink(s));
  });
  it("the wording rule gives the same answer for every sample", async () => {
    for (const s of ["A plain line", "Skill  Passport", "skill passport", "mentor-gated", "Behaviou" + "ral", "behavioral", "a < b", "a > b", "Your Behavioral Evidence Report"]) expect((await c.query(`select public.ad_wording_ok($1) r`, [s])).rows[0].r, s).toBe(adWordingOk(s));
  });
  it("the topics and places are the same lists", async () => {
    const r = (await c.query(`select public.ad_known_topics() t, public.ad_known_placements() p`)).rows[0];
    expect(r.t).toEqual([...TOPICS]); expect(r.p).toEqual([...PLACEMENTS]);
  });
});

describe("the first drafts and the rollback", () => {
  it("four drafts are seeded and none is live", async () => {
    const r = (await c.query(`select headline, status, audience from public.ads where headline in ('Probation Blueprint', 'AI-Ready Behaviors', 'Evidence beyond the interview', 'Reports candidates choose to share') order by headline`)).rows;
    expect(r).toEqual([
      { headline: "AI-Ready Behaviors", status: "draft", audience: "candidate" }, { headline: "Evidence beyond the interview", status: "draft", audience: "employer" },
      { headline: "Probation Blueprint", status: "draft", audience: "candidate" }, { headline: "Reports candidates choose to share", status: "draft", audience: "employer" }]);
    const ids = (await c.query(`select ad_id from public.ads where headline in ('Probation Blueprint', 'AI-Ready Behaviors', 'Evidence beyond the interview', 'Reports candidates choose to share')`)).rows.map((x) => x.ad_id);
    expect((await live()).filter((x) => ids.includes(x))).toEqual([]);
  });
  it("applying the migration again changes nothing", async () => {
    const before = (await c.query(`select count(*)::int n from public.ads`)).rows[0].n;
    await c.query(readFileSync(new URL("../../../supabase/migrations/20270269000000_internal_ads.sql", import.meta.url), "utf8"));
    expect((await c.query(`select count(*)::int n from public.ads`)).rows[0].n).toBe(before);
  });
  it("the rollback script removes every table and function the migration made (rehearsed inside a transaction that is then undone)", async () => {
    await c.query("begin");
    try {
      await c.query(readFileSync(new URL("../../../docs/day1/evidence/rollback_internal_ads.sql", import.meta.url), "utf8"));
      const left = (await c.query(`select (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relname in ('ads', 'ad_daily_counts', 'ad_rate_buckets'))::int t,
        (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('ads_public', 'ad_count', 'ad_totals', 'ad_save', 'ad_set_status', 'ad_delete', 'ad_is_live', 'ad_link_ok', 'ad_wording_ok', 'ad_known_topics', 'ad_known_placements'))::int f`)).rows[0];
      expect(left).toEqual({ t: 0, f: 0 });
    } finally { await c.query("rollback"); }
    expect((await c.query(`select count(*)::int n from public.ads`)).rows[0].n).toBeGreaterThan(0);
  });
});

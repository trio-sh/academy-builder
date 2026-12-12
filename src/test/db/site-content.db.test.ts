/**
 * Site content: an administrator changes the wording, images, links and visible sections of the public pages without a developer.
 * Anyone reads what is published; only an administrator drafts, publishes, reverts and restores, only through the functions; every change is in the history; the house rules for
 * wording and addresses are enforced in the database. Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { asRole, connect, mkParticipant, RUN } from "./helpers";

let c: pg.Client; let ADM: string; let CAND: string; let MENT: string;
// a page of its own for each run: the history is append-only, so an earlier run's rows cannot be cleared away
const PAGE = `/cms-test-${RUN}`; const OTHER = `${PAGE}-other`;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const anon = (sql: string) => asRole(c, "anon", null, sql);
const save = (u: string, key: string, kind: string, orig: string, value: string, revert = false) =>
  as(u, `select public.site_content_save_draft('${PAGE}', '${key}', '${kind}', '${orig.replace(/'/g, "''")}', '${value.replace(/'/g, "''")}', ${revert})`);
const count = async (sql: string) => Number((await c.query(`select count(*)::int n from (${sql}) q`)).rows[0].n);

beforeAll(async () => {
  c = await connect();
  ADM = await mkParticipant(c, "cms-adm", "admin"); CAND = await mkParticipant(c, "cms-cand"); MENT = await mkParticipant(c, "cms-ment", "mentor");
  await c.query(`delete from public.site_content where page_path = '${PAGE}'; delete from public.site_content_draft where page_path = '${PAGE}'`).catch(() => {});
});
afterAll(async () => { await c.query(`delete from public.site_content where page_path = '${PAGE}'; delete from public.site_content_draft where page_path = '${PAGE}'`).catch(() => {}); await c.end(); });

describe("who may do what", () => {
  it("a draft is the administrator's alone: others cannot save, publish, discard or restore", async () => {
    for (const u of [CAND, MENT]) {
      for (const sql of [
        `select public.site_content_save_draft('${PAGE}','t:aa','text','a','b',false)`,
        `select public.site_content_publish('${PAGE}')`, `select public.site_content_discard('${PAGE}')`, `select public.site_content_restore(1)`])
        expect((await as(u, sql)).msg, sql).toContain("SITE_CONTENT_ADMIN_ONLY");
    }
    expect((await anon(`select public.site_content_publish('${PAGE}')`)).msg).toMatch(/permission denied|ADMIN_ONLY/);
  });
  it("nobody reaches the tables directly, an administrator included", async () => {
    for (const u of [ADM, CAND]) {
      expect((await as(u, `insert into public.site_content(page_path,content_key,kind,original,value) values ('${PAGE}','t:zz','text','a','b')`)).msg, "insert").toMatch(/permission denied/);
      expect((await as(u, `update public.site_content set value='x'`)).msg, "update").toMatch(/permission denied/);
      expect((await as(u, `delete from public.site_content`)).msg, "delete").toMatch(/permission denied/);
      expect((await as(u, `insert into public.site_content_draft(page_path,content_key,kind,original,value) values ('${PAGE}','t:zz','text','a','b')`)).msg, "draft insert").toMatch(/permission denied/);
    }
  });
  it("drafts and history are readable by administrators only; what is published is readable by everyone", async () => {
    expect((await save(ADM, "t:readme", "text", "Old line", "New line")).msg).toBe("ok");
    expect(await count(`select 1 from public.site_content_draft`)).toBeGreaterThan(0);
    const visible = async (u: string | null, table: string, role = "authenticated") => { const r = await as(u, `select count(*)::int r from public.${table}`, role); return r.msg === "ok" ? r.r : -1; };
    expect(await visible(ADM, "site_content_draft")).toBeGreaterThan(0);
    expect(await visible(CAND, "site_content_draft")).toBe(0);
    expect(await visible(null, "site_content_draft", "anon")).toBe(-1);
    expect(await visible(CAND, "site_content_history")).toBe(0);
    expect(await visible(null, "site_content_history", "anon")).toBe(-1);
    expect(await visible(null, "site_content", "anon")).toBeGreaterThanOrEqual(0);
    await as(ADM, `select public.site_content_discard('${PAGE}')`);
  });
});

describe("draft, publish, revert, restore", () => {
  it("a draft is not public until it is published, and publishing records who and what", async () => {
    expect((await save(ADM, "t:headline", "text", "Original headline", "A better headline")).msg).toBe("ok");
    expect((await anon(`select count(*)::int r from public.site_content where page_path='${PAGE}'`)).r).toBe(0);
    const pub = await as(ADM, `select public.site_content_publish('${PAGE}') r`);
    expect(pub.r).toBe(1);
    const row = (await anon(`select value, original from public.site_content where page_path='${PAGE}' and content_key='t:headline'`)).rows[0];
    expect(row).toEqual({ value: "A better headline", original: "Original headline" });
    expect(await count(`select 1 from public.site_content_draft where page_path='${PAGE}'`)).toBe(0);
    const h = (await c.query(`select action, actor, value from public.site_content_history where page_path='${PAGE}' and content_key='t:headline'`)).rows;
    expect(h).toEqual([{ action: "publish", actor: ADM, value: "A better headline" }]);
  });
  it("publishing one page leaves another page's drafts alone", async () => {
    await as(ADM, `select public.site_content_save_draft('${OTHER}','t:other','text','a','b',false)`);
    await save(ADM, "t:second", "text", "Second original", "Second new");
    expect((await as(ADM, `select public.site_content_publish('${PAGE}') r`)).r).toBe(1);
    expect(await count(`select 1 from public.site_content_draft where page_path='${OTHER}'`)).toBe(1);
    await as(ADM, `select public.site_content_discard('${OTHER}')`);
  });
  it("a revert takes the change off the page and is recorded; restoring an earlier version puts it back", async () => {
    await save(ADM, "t:headline", "text", "Original headline", "", true);
    await as(ADM, `select public.site_content_publish('${PAGE}')`);
    expect((await anon(`select count(*)::int r from public.site_content where page_path='${PAGE}' and content_key='t:headline'`)).r).toBe(0);
    const first = (await c.query(`select history_id from public.site_content_history where page_path='${PAGE}' and content_key='t:headline' and action='publish' order by history_id limit 1`)).rows[0].history_id;
    expect((await as(ADM, `select public.site_content_restore(${first})`)).msg).toBe("ok");
    expect((await anon(`select value r from public.site_content where page_path='${PAGE}' and content_key='t:headline'`)).r).toBe("A better headline");
    const actions = (await c.query(`select action from public.site_content_history where page_path='${PAGE}' and content_key='t:headline' order by history_id`)).rows.map((r) => r.action);
    expect(actions).toEqual(["publish", "revert", "restore"]);
  });
  it("restoring a revert takes the change off again", async () => {
    const rev = (await c.query(`select history_id from public.site_content_history where page_path='${PAGE}' and content_key='t:headline' and action='revert' limit 1`)).rows[0].history_id;
    expect((await as(ADM, `select public.site_content_restore(${rev})`)).msg).toBe("ok");
    expect((await anon(`select count(*)::int r from public.site_content where page_path='${PAGE}' and content_key='t:headline'`)).r).toBe(0);
  });
  it("one published change can be taken off at once, by an administrator only, without publishing anyone's other drafts", async () => {
    await save(ADM, "t:takeoff", "text", "Takeoff original", "Takeoff new"); await as(ADM, `select public.site_content_publish('${PAGE}')`);
    await save(ADM, "t:pending", "text", "Pending original", "Pending new");
    expect((await as(CAND, `select public.site_content_unpublish('${PAGE}','t:takeoff')`)).msg).toContain("SITE_CONTENT_ADMIN_ONLY");
    expect((await as(ADM, `select public.site_content_unpublish('${PAGE}','t:takeoff')`)).msg).toBe("ok");
    expect((await anon(`select count(*)::int r from public.site_content where page_path='${PAGE}' and content_key='t:takeoff'`)).r).toBe(0);
    expect((await anon(`select count(*)::int r from public.site_content where page_path='${PAGE}' and content_key='t:pending'`)).r).toBe(0);
    expect(await count(`select 1 from public.site_content_draft where page_path='${PAGE}' and content_key='t:pending'`)).toBe(1);
    expect((await c.query(`select action, value from public.site_content_history where page_path='${PAGE}' and content_key='t:takeoff' order by history_id desc limit 1`)).rows[0]).toEqual({ action: "revert", value: null });
    await as(ADM, `select public.site_content_discard('${PAGE}')`);
  });
  it("the history cannot be edited or erased, by anyone", async () => {
    for (const sql of [`update public.site_content_history set value='x'`, `delete from public.site_content_history`]) {
      const r = await c.query("begin").then(() => c.query(sql)).then(() => "ok", (e) => String(e.message));
      await c.query("rollback");
      expect(r).toContain("T3A_APPEND_ONLY");
    }
  });
  it("an image can be swapped, a link retargeted and a section hidden", async () => {
    expect((await save(ADM, "i:hero", "image", "/video/hero.jpg", "https://example.org/new.jpg")).msg).toBe("ok");
    expect((await save(ADM, "l:cta", "link", "/get-started", "mailto:hello@the3rdacademy.com?subject=Pilot")).msg).toBe("ok");
    expect((await save(ADM, "s:3:abc", "hide", "Section three", "hidden")).msg).toBe("ok");
    expect((await as(ADM, `select public.site_content_publish('${PAGE}') r`)).r).toBe(3);
  });
});

describe("what may not be published", () => {
  const refused = async (kind: string, value: string, code: string) => expect((await save(ADM, "t:bad", kind, "x", value)).msg, `${kind}: ${value}`).toContain(code);
  it("keeps the wording rules: the retired product name, the retired validation phrase and the non-American spelling", async () => {
    await refused("text", "Earn your Skill Passport", "SITE_CONTENT_WORDING_REFUSED");
    await refused("text", "Mentor-gated checks", "SITE_CONTENT_WORDING_REFUSED");
    await refused("text", "A Behavioural Evidence Report", "SITE_CONTENT_WORDING_REFUSED");
    expect((await save(ADM, "t:ok", "text", "x", "A Behavioral Evidence Report, résumé and workplace-pressure moments")).msg).toBe("ok");
  });
  it("accepts only safe addresses for links and images", async () => {
    await refused("link", "javascript:alert(1)", "SITE_CONTENT_LINK_REFUSED");
    await refused("link", "ftp://example.org", "SITE_CONTENT_LINK_REFUSED");
    await refused("image", "data:image/png;base64,AAAA", "SITE_CONTENT_IMAGE_REFUSED");
    await refused("image", "http://insecure.example/a.png", "SITE_CONTENT_IMAGE_REFUSED");
    for (const v of ["https://example.org/x", "/get-started", "#top", "mailto:a@b.co", "tel:+15551234"]) expect((await save(ADM, "l:good", "link", "x", v)).msg, v).toBe("ok");
  });
  it("refuses an unknown kind, an oversize value, a malformed key and a hide that says anything but hidden", async () => {
    await refused("banner", "x", "SITE_CONTENT_KIND_UNKNOWN");
    await refused("text", "x".repeat(4001), "SITE_CONTENT_VALUE_TOO_LONG");
    await refused("hide", "shown", "SITE_CONTENT_VALUE_REFUSED");
    expect((await save(ADM, "BAD KEY", "text", "x", "y")).msg).toMatch(/check constraint|violates/);
  });
  it("re-checks at publish, so a draft that predates a rule cannot go live", async () => {
    await c.query(`insert into public.site_content_draft(page_path,content_key,kind,original,value,updated_by) values ('${PAGE}','t:sneak','text','x','Earn your Skill Passport','${ADM}')`);
    expect((await as(ADM, `select public.site_content_publish('${PAGE}')`)).msg).toContain("SITE_CONTENT_WORDING_REFUSED");
    await c.query(`delete from public.site_content_draft where page_path='${PAGE}'`);
  });
});

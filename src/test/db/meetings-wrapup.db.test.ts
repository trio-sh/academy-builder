/**
 * Meetings, phase 3b: the transcript starts on for board and employer meetings and never for a mentor and candidate meeting; the wrap-up after a meeting is claimed once, retried a limited number of times and
 * finished; the Board forum is for administrators only, and a summary is posted once per meeting. Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, EMP: string, MENT: string, CAND: string, STRANGER: string;
const tag = () => `wu-${++seq}`;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: (string | number | boolean | null)[]) => as(u, `select public.${fn}(${args.map((a) => (a === null ? "null" : typeof a === "string" ? `'${a.replace(/'/g, "''")}'` : String(a))).join(", ")}) r`);
const mk = async (u: string, kind: string, invitees: string[]) => {
  const r = await as(u, `select public.meeting_create('${kind}', 'W', array[${invitees.map((i) => `'${i}'::uuid`).join(",")}]::uuid[], null, 60, null, 'none', false) r`);
  if (r.msg !== "ok") throw new Error(r.msg); return r.r as string;
};
const status = async (id: string) => (await c.query(`select wrapup_status s, wrapup_tries t, status from public.meetings where meeting_id='${id}'`)).rows[0];
const claimed = async (limit = 5, id: string | null = null): Promise<string[]> => { const r = await c.query("begin"); void r; try { await c.query("set local role service_role"); const q = await c.query(`select meeting_id::text from public.meeting_wrapup_claim(${limit}, ${id ? `'${id}'` : "null"})`); await c.query("commit"); return q.rows.map((x) => x.meeting_id); } catch (e) { await c.query("rollback"); throw e; } };

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); ADM2 = await mkParticipant(c, tag(), "admin"); EMP = await mkParticipant(c, tag(), "employer");
  MENT = await mkParticipant(c, tag(), "mentor"); CAND = await mkParticipant(c, tag()); STRANGER = await mkParticipant(c, tag());
  const mp = (await run(c, `insert into mentor_profiles(profile_id) values ('${MENT}') returning id`))[0].id;
  const cp = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND}') returning id`))[0].id;
  await run(c, `insert into mentor_assignments(mentor_id, candidate_id, status) values ('${mp}','${cp}','active')`);
});
afterAll(async () => { await c.end(); });

describe("what starts on", () => {
  it("a board or employer meeting starts with the transcript on; a mentor and candidate meeting starts off", async () => {
    const b = await mk(ADM, "board", [ADM2]), e = await mk(ADM, "admin_employer", [EMP]), m = await mk(MENT, "mentor_candidate", [CAND]);
    const t = async (id: string) => (await c.query(`select transcribe from public.meetings where meeting_id='${id}'`)).rows[0].transcribe;
    expect([await t(b), await t(e), await t(m)]).toEqual([true, true, false]);
    // and the host can still turn it off
    await call(ADM, "meeting_set_transcription", b, false); expect(await t(b)).toBe(false);
  });
});

describe("the wrap-up", () => {
  const ended = async (kind = "board") => { const id = await mk(ADM, kind, [kind === "board" ? ADM2 : EMP]); await call(ADM, "meeting_end", id); return id; };
  it("is due when a meeting with the transcript ends, not when one without it ends, and not for a meeting still open", async () => {
    const open = await mk(ADM, "board", [ADM2]); expect((await status(open)).s).toBeNull();
    const on = await ended(); expect((await status(on)).s).toBe("pending");
    const off = await mk(ADM, "board", [ADM2]); await call(ADM, "meeting_set_transcription", off, false); await call(ADM, "meeting_end", off); expect((await status(off)).s).toBeNull();
    const mentor = await mk(MENT, "mentor_candidate", [CAND]); await call(MENT, "meeting_end", mentor); expect((await status(mentor)).s).toBeNull();
  });
  it("is claimed once: a second claim gets nothing, only the server can claim, and a claim can be for one meeting", async () => {
    const a = await ended(), b = await ended();
    expect(await claimed(5, a)).toEqual([a]); expect((await status(a)).s).toBe("working"); expect((await status(a)).t).toBe(1);
    expect(await claimed(5, a)).toEqual([]);
    expect(await claimed(5, b)).toEqual([b]); expect(await claimed(5, b)).toEqual([]);
    expect((await call(ADM, "meeting_wrapup_claim")).msg).toMatch(/permission denied/);
    expect((await as(null, `select * from public.meeting_wrapup_claim()`, "anon")).msg).toMatch(/permission denied/);
  });
  it("records how it went; only a claimed one can be finished; finishing twice changes nothing", async () => {
    const a = await ended();
    await asService(c, `select public.meeting_wrapup_finish('${a}', 'done', true, true)`); expect((await status(a)).s).toBe("pending");   // not claimed yet
    await claimed(5, a);
    expect((await asService(c, `select public.meeting_wrapup_finish('${a}', 'bogus')`)).msg).toContain("WRAPUP_STATUS_INVALID");
    expect((await asService(c, `select public.meeting_wrapup_finish('${a}', 'done', true, true)`)).msg).toBe("ok");
    expect((await status(a)).s).toBe("done");
    const r = (await c.query(`select wrapup_posted_at is not null p, wrapup_emailed_at is not null e from public.meetings where meeting_id='${a}'`)).rows[0]; expect(r).toEqual({ p: true, e: true });
    expect(await claimed(5, a)).toEqual([]);                                      // done is done
    expect((await call(ADM, "meeting_wrapup_finish", a, "failed")).msg).toMatch(/permission denied/);
  });
  it("a failure is tried again after five minutes, up to three times; a claim that was never finished is taken again after fifteen minutes", async () => {
    const a = await ended();
    await claimed(5, a); await asService(c, `select public.meeting_wrapup_finish('${a}', 'failed')`);
    expect(await claimed(5, a)).toEqual([]);                                         // too soon
    await run(c, `update public.meetings set wrapup_at = now() - interval '6 minutes' where meeting_id='${a}'`); expect(await claimed(5, a)).toEqual([a]);       // try 2
    await asService(c, `select public.meeting_wrapup_finish('${a}', 'failed')`); await run(c, `update public.meetings set wrapup_at = now() - interval '6 minutes' where meeting_id='${a}'`);
    expect(await claimed(5, a)).toEqual([a]);                                        // try 3
    await asService(c, `select public.meeting_wrapup_finish('${a}', 'failed')`); await run(c, `update public.meetings set wrapup_at = now() - interval '6 minutes' where meeting_id='${a}'`);
    expect(await claimed(5, a)).toEqual([]);                                         // no fourth
    const b = await ended(); await claimed(5, b); expect(await claimed(5, b)).toEqual([]);
    await run(c, `update public.meetings set wrapup_at = now() - interval '16 minutes' where meeting_id='${b}'`); expect(await claimed(5, b)).toEqual([b]);
  });
  it("a meeting nobody ended is ended, and wrapped up, once nothing has been said for 45 minutes", async () => {
    const id = await mk(ADM, "board", [ADM2]);
    await run(c, `insert into public.meeting_admissions(meeting_id,user_id,status) values ('${id}','${ADM}','admitted') on conflict do nothing`);
    await run(c, `insert into public.meeting_captions(meeting_id, speaker_id, body, spoken_at) values ('${id}','${ADM}','last words', now() - interval '30 minutes')`);
    expect(await claimed(20, id)).toEqual([]); expect((await status(id)).status).toBe("open");
    await run(c, `update public.meeting_captions set spoken_at = now() - interval '50 minutes' where meeting_id='${id}'`);
    expect(await claimed(20, id)).toEqual([id]); expect((await status(id)).status).toBe("ended");
    const quiet = await mk(ADM, "board", [ADM2]); expect(await claimed(20, quiet)).toEqual([]); expect((await status(quiet)).status).toBe("open");       // nothing was ever said: left alone
  });
});

describe("the Board forum", () => {
  it("is for administrators only: read and write; not employers, mentors, candidates or signed-out visitors", async () => {
    expect((await call(ADM, "board_forum_post", "general", "First post", null, "Hello")).msg).toBe("ok");
    const n = async (u: string | null, role = "authenticated") => { const r = await as(u, `select count(*)::int r from public.board_forum_posts`, role); return r.msg === "ok" ? r.r : -1; };
    expect(await n(ADM)).toBeGreaterThan(0); expect(await n(ADM2)).toBeGreaterThan(0);
    for (const u of [EMP, MENT, CAND, STRANGER]) { expect(await n(u), u).toBe(0); expect((await call(u, "board_forum_post", "general", "let me in")).msg, u).toContain("FORUM_ADMIN_ONLY"); }
    expect(await n(null, "anon")).toBe(-1);
    expect((await as(EMP, `select count(*)::int r from public.board_forum_channels`)).r).toBe(0); expect((await as(ADM, `select count(*)::int r from public.board_forum_channels`)).r).toBe(1);
  });
  it("posts and replies are checked: real channel, a body, replies only one level and in the same channel; nothing can be written directly", async () => {
    const top = (await call(ADM, "board_forum_post", "general", "Top")).r as number;
    expect((await call(ADM2, "board_forum_post", "general", "A reply", top)).msg).toBe("ok");
    const reply = (await c.query(`select post_id from public.board_forum_posts where parent_id=${top}`)).rows[0].post_id;
    expect((await call(ADM, "board_forum_post", "general", "reply to a reply", reply)).msg).toContain("FORUM_REPLY_INVALID");
    expect((await call(ADM, "board_forum_post", "general", "to nothing", 99999999)).msg).toContain("FORUM_REPLY_INVALID");
    expect((await call(ADM, "board_forum_post", "nowhere", "x")).msg).toContain("FORUM_CHANNEL_UNKNOWN");
    for (const bad of ["", "   ", "x".repeat(8001)]) expect((await call(ADM, "board_forum_post", "general", bad)).msg).toContain("FORUM_POST_INVALID");
    expect((await as(ADM, `insert into public.board_forum_posts(channel_id, body) select channel_id, 'direct' from public.board_forum_channels`)).msg).toMatch(/permission denied/);
    expect((await as(ADM, `update public.board_forum_posts set body='edited'`)).msg).toMatch(/permission denied/);
  });
  it("an author deletes their own post, another administrator cannot, and a posted summary can be removed by any administrator; one summary per meeting", async () => {
    const mine = (await call(ADM, "board_forum_post", "general", "Mine")).r as number;
    expect((await call(ADM2, "board_forum_delete", mine)).msg).toContain("FORUM_AUTHOR_ONLY"); expect((await call(EMP, "board_forum_delete", mine)).msg).toContain("FORUM_ADMIN_ONLY");
    expect((await call(ADM, "board_forum_delete", mine)).msg).toBe("ok");
    const id = await mk(ADM, "board", [ADM2]);
    const ins = `insert into public.board_forum_posts(channel_id, kind, meeting_id, body) select channel_id, 'meeting_summary', '${id}', 'Summary' from public.board_forum_channels where slug='general' returning post_id r`;
    const first = await asService(c, ins); expect(first.msg).toBe("ok");
    expect((await asService(c, ins)).msg).toMatch(/duplicate key|unique/);          // posted once
    expect((await call(ADM2, "board_forum_delete", first.r as number)).msg).toBe("ok");
  });
});

/**
 * Meetings, phase 2: admission, the waiting room, lock, remove, mute, hands and scheduling. Every power of the host over other people is a database rule: only the host has it, only through the
 * functions, and a host can mute but never unmute. Synthetic people; throwaway database only (with a stand-in realtime schema to run the channel policies).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, E1: string, E2: string, E3: string, MENT: string, CAND: string, STRANGER: string;
const tag = () => `p2-${++seq}`;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: (string | number | boolean | null)[]) => as(u, `select public.${fn}(${args.map((a) => (a === null ? "null" : typeof a === "string" ? `'${a}'` : String(a))).join(", ")}) r`);
const create = (u: string, kind: string, invitees: string[], extra = "") => as(u, `select public.meeting_create('${kind}', 'P2 meeting', array[${invitees.map((i) => `'${i}'::uuid`).join(",")}]::uuid[]${extra}) r`);
const mk = async (u: string, kind: string, invitees: string[], extra = "") => { const r = await create(u, kind, invitees, extra); if (r.msg !== "ok") throw new Error(r.msg); return r.r as string; };
const status = async (id: string, u: string) => (await c.query(`select status from public.meeting_admissions where meeting_id='${id}' and user_id='${u}'`)).rows[0]?.status ?? null;
const count = async (u: string | null, sql: string, role = "authenticated") => { const r = await as(u, `select count(*)::int r from (${sql}) q`, role); return r.msg === "ok" ? (r.r as number) : -1; };
const canJoin = async (id: string, u: string) => (await as(u, `select public.meeting_can_join('${id}') r`)).r as boolean;
async function onTopic(u: string, topic: string, sql: string) {
  await c.query("begin"); let msg = "ok"; let rows: any[] = [];
  try {
    await c.query("set local role authenticated");
    await c.query(`select set_config('request.jwt.claims', '${JSON.stringify({ role: "authenticated", sub: u })}', true), set_config('request.jwt.claim.sub', '${u}', true), set_config('realtime.topic', '${topic}', true)`);
    rows = (await c.query(sql)).rows;
  } catch (e: any) { msg = e.message; }
  await c.query(msg === "ok" ? "commit" : "rollback");
  return { msg, rows };
}
const send = (u: string, id: string) => onTopic(u, `meeting:${id}`, `insert into realtime.messages(topic, extension, payload, event, private) values ('meeting:${id}', 'broadcast', '{}'::jsonb, 'signal', true)`);

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); ADM2 = await mkParticipant(c, tag(), "admin");
  E1 = await mkParticipant(c, tag(), "employer"); E2 = await mkParticipant(c, tag(), "employer"); E3 = await mkParticipant(c, tag(), "employer");
  MENT = await mkParticipant(c, tag(), "mentor"); CAND = await mkParticipant(c, tag()); STRANGER = await mkParticipant(c, tag());
  const mp = (await run(c, `insert into mentor_profiles(profile_id) values ('${MENT}') returning id`))[0].id;
  const cp = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND}') returning id`))[0].id;
  await run(c, `insert into mentor_assignments(mentor_id, candidate_id, status) values ('${mp}','${cp}','active')`);
});
afterAll(async () => { await c.end(); });

describe("admission", () => {
  it("a meeting with employers has a waiting room by default; the others do not; the host is let in at once", async () => {
    const e = await mk(ADM, "admin_employer", [E1]), b = await mk(ADM, "board", [ADM2]), m = await mk(MENT, "mentor_candidate", [CAND]);
    expect((await c.query(`select meeting_id::text, waiting_room from public.meetings where meeting_id in ('${e}','${b}','${m}')`)).rows.map((r) => [r.meeting_id === e ? "e" : r.meeting_id === b ? "b" : "m", r.waiting_room]).sort())
      .toEqual([["b", false], ["e", true], ["m", false]]);
    expect((await call(ADM, "meeting_request_entry", e)).r).toBe("admitted");
    expect(await status(e, ADM)).toBe("admitted");
  });
  it("the host can turn the waiting room on or off when creating, and later", async () => {
    const id = await mk(ADM, "board", [ADM2], ", null, 60, null, 'none', true");
    expect((await call(ADM2, "meeting_request_entry", id)).r).toBe("waiting");
    expect((await call(ADM2, "meeting_set_waiting_room", id, false)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_set_waiting_room", id, false)).msg).toBe("ok");
    const id2 = await mk(ADM, "board", [ADM2]);
    await call(ADM, "meeting_set_waiting_room", id2, true);
    expect((await call(ADM2, "meeting_request_entry", id2)).r).toBe("waiting");
  });
  it("without a waiting room a member is let in on asking; with one they wait; a stranger and a signed-out visitor get nowhere", async () => {
    const open = await mk(ADM, "board", [ADM2]), waiting = await mk(ADM, "admin_employer", [E1]);
    expect((await call(ADM2, "meeting_request_entry", open)).r).toBe("admitted");
    expect((await call(E1, "meeting_request_entry", waiting)).r).toBe("waiting");
    expect((await call(STRANGER, "meeting_request_entry", waiting)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await as(null, `select public.meeting_request_entry('${waiting}')`, "anon")).msg).toMatch(/permission denied/);
  });
  it("being in the waiting room is not being in the call: no channel, no chat, no relay, no history, and an admission is needed for each", async () => {
    const id = await mk(ADM, "admin_employer", [E1]);
    await call(ADM, "meeting_request_entry", id); await call(E1, "meeting_request_entry", id);
    await call(ADM, "meeting_post_message", id, "before"); 
    expect(await canJoin(id, E1)).toBe(false);
    expect((await send(E1, id)).msg).toMatch(/row-level security/);
    expect((await call(E1, "meeting_post_message", id, "let me in")).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect(await count(E1, `select 1 from public.meeting_messages where meeting_id='${id}'`)).toBe(0);
    expect((await call(E1, "meeting_raise_hand", id)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await call(ADM, "meeting_admit", id, E1)).msg).toBe("ok");
    expect(await canJoin(id, E1)).toBe(true);
    expect((await send(E1, id)).msg).toBe("ok");
    expect(await count(E1, `select 1 from public.meeting_messages where meeting_id='${id}'`)).toBe(1);
  });
  it("only the host admits or denies; deny is for someone waiting; a denied person cannot ask again but the host can still admit them", async () => {
    const id = await mk(ADM, "admin_employer", [E1, E2]);
    await call(ADM, "meeting_request_entry", id); await call(E1, "meeting_request_entry", id); await call(E2, "meeting_request_entry", id);
    for (const u of [E1, E2, STRANGER]) { expect((await call(u, "meeting_admit", id, E2)).msg).toContain("MEETING_HOST_ONLY"); expect((await call(u, "meeting_deny", id, E2)).msg).toContain("MEETING_HOST_ONLY"); }
    expect((await call(ADM, "meeting_deny", id, E1)).msg).toBe("ok"); expect(await status(id, E1)).toBe("denied");
    expect((await call(ADM, "meeting_deny", id, E1)).msg).toContain("MEETING_NOBODY_WAITING");
    expect((await call(E1, "meeting_request_entry", id)).msg).toContain("MEETING_ENTRY_REFUSED");
    expect((await call(ADM, "meeting_admit", id, E1)).msg).toBe("ok"); expect(await canJoin(id, E1)).toBe(true);
    expect((await call(ADM, "meeting_admit", id, STRANGER)).msg).toContain("MEETING_INVITEE_NOT_ALLOWED");
  });
  it("an ended meeting lets nobody in or out of anything", async () => {
    const id = await mk(ADM, "board", [ADM2]); await call(ADM, "meeting_request_entry", id);
    await call(ADM, "meeting_end", id);
    expect((await call(ADM2, "meeting_request_entry", id)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await call(ADM, "meeting_admit", id, ADM2)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect(await canJoin(id, ADM)).toBe(false);
  });
  it("who sees the admissions: a person their own, the people in the call everyone's, strangers none", async () => {
    const id = await mk(ADM, "admin_employer", [E1, E2]);
    await call(ADM, "meeting_request_entry", id); await call(E1, "meeting_request_entry", id); await call(E2, "meeting_request_entry", id); await call(ADM, "meeting_admit", id, E1);
    expect(await count(E2, `select 1 from public.meeting_admissions where meeting_id='${id}'`)).toBe(1);          // waiting: only their own row
    expect(await count(E1, `select 1 from public.meeting_admissions where meeting_id='${id}'`)).toBe(3);
    expect(await count(ADM, `select 1 from public.meeting_admissions where meeting_id='${id}'`)).toBe(3);
    expect(await count(STRANGER, `select 1 from public.meeting_admissions where meeting_id='${id}'`)).toBe(0);
    expect(await count(null, `select 1 from public.meeting_admissions`, "anon")).toBe(-1);
  });
});

describe("remove and lock", () => {
  it("the host removes someone for good; nobody else can, not even the host themselves", async () => {
    const id = await mk(ADM, "board", [ADM2, E1 && (await mkParticipant(c, tag(), "admin"))]);
    const [x, y] = (await c.query(`select user_id from public.meeting_members where meeting_id='${id}' and member_role='guest' order by user_id`)).rows.map((r) => r.user_id as string);
    for (const u of [ADM, x, y]) await call(u, "meeting_request_entry", id);
    await call(x, "meeting_post_message", id, "a message"); await call(x, "meeting_raise_hand", id);
    expect((await call(y, "meeting_remove", id, x)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_remove", id, ADM)).msg).toContain("MEETING_HOST_CANNOT_REMOVE_SELF");
    expect((await call(ADM, "meeting_remove", id, STRANGER)).msg).toContain("MEETING_INVITEE_NOT_ALLOWED");
    expect((await call(ADM, "meeting_remove", id, x)).msg).toBe("ok");
    expect(await canJoin(id, x)).toBe(false);
    expect((await send(x, id)).msg).toMatch(/row-level security/);
    expect(await count(x, `select 1 from public.meeting_messages where meeting_id='${id}'`)).toBe(0);
    expect((await call(x, "meeting_request_entry", id)).msg).toContain("MEETING_ENTRY_REFUSED");
    expect((await call(ADM, "meeting_admit", id, x)).msg).toContain("MEETING_ENTRY_REFUSED");
    expect((await c.query(`select raised from public.meeting_hands where meeting_id='${id}' and user_id='${x}'`)).rows[0].raised).toBe(false);
    expect(await canJoin(id, y)).toBe(true);           // everyone else carries on
  });
  it("a locked room lets nobody new in, even from the waiting room, but those already in can come back; unlocking opens it again", async () => {
    const id = await mk(ADM, "admin_employer", [E1, E2, E3]);
    await call(ADM, "meeting_request_entry", id); await call(E1, "meeting_request_entry", id); await call(ADM, "meeting_admit", id, E1);
    await call(E3, "meeting_request_entry", id);                              // waiting before the lock
    expect((await call(E1, "meeting_set_locked", id, true)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(STRANGER, "meeting_set_locked", id, true)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_set_locked", id, true)).msg).toBe("ok");
    expect((await call(E2, "meeting_request_entry", id)).msg).toContain("MEETING_LOCKED");
    expect(await status(id, E2)).toBeNull();
    expect((await call(E1, "meeting_request_entry", id)).r).toBe("admitted");        // already in: may come back
    expect(await canJoin(id, E3)).toBe(false);
    expect((await call(ADM, "meeting_set_locked", id, false)).msg).toBe("ok");
    expect((await call(E2, "meeting_request_entry", id)).r).toBe("waiting");
  });
});

describe("hands", () => {
  let id: string;
  beforeAll(async () => {
    id = await mk(ADM, "board", [ADM2, E1 && (await mkParticipant(c, tag(), "admin")), await mkParticipant(c, tag(), "admin")]);
    for (const u of (await c.query(`select user_id from public.meeting_members where meeting_id='${id}'`)).rows.map((r) => r.user_id)) await call(u, "meeting_request_entry", id);
  });
  const guests = async () => (await c.query(`select user_id from public.meeting_members where meeting_id='${id}' and member_role='guest' order by user_id`)).rows.map((r) => r.user_id as string);
  const queue = async () => (await c.query(`select user_id from public.meeting_hands where meeting_id='${id}' and raised order by raised_at, user_id`)).rows.map((r) => r.user_id as string);
  it("a person raises their own hand; the queue is the order hands went up, and raising again does not jump the queue", async () => {
    const [a, b, d] = await guests();
    await call(b, "meeting_raise_hand", id); await new Promise((r) => setTimeout(r, 15)); await call(a, "meeting_raise_hand", id); await new Promise((r) => setTimeout(r, 15)); await call(d, "meeting_raise_hand", id);
    expect(await queue()).toEqual([b, a, d]);
    await call(b, "meeting_raise_hand", id);
    expect(await queue()).toEqual([b, a, d]);
  });
  it("a person lowers their own hand; the host may lower anyone's; nobody else may", async () => {
    const [a, b, d] = await guests();
    expect((await call(a, "meeting_lower_hand", id, d)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(a, "meeting_lower_hand", id)).msg).toBe("ok");
    expect(await queue()).not.toContain(a);
    expect((await call(ADM, "meeting_lower_hand", id, d)).msg).toBe("ok");
    expect(await queue()).toEqual([b]);
    expect((await call(STRANGER, "meeting_lower_hand", id)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
  });
  it("only people in the call see the hands, and nobody writes the table directly", async () => {
    expect(await count(STRANGER, `select 1 from public.meeting_hands where meeting_id='${id}'`)).toBe(0);
    expect(await count(ADM2, `select 1 from public.meeting_hands where meeting_id='${id}'`)).toBeGreaterThan(0);
    for (const u of [ADM, ADM2]) { expect((await as(u, `insert into public.meeting_hands(meeting_id,user_id,raised) values ('${id}','${u}',true)`)).msg).toMatch(/permission denied/); expect((await as(u, `update public.meeting_hands set raised=false`)).msg).toMatch(/permission denied/); }
  });
});

describe("mute: the host can mute, never unmute", () => {
  let id: string; let a: string, b: string;
  beforeAll(async () => {
    id = await mk(ADM, "board", [ADM2, await mkParticipant(c, tag(), "admin")]);
    [a, b] = (await c.query(`select user_id from public.meeting_members where meeting_id='${id}' and member_role='guest' order by user_id`)).rows.map((r) => r.user_id as string);
    for (const u of [ADM, a, b]) await call(u, "meeting_request_entry", id);
  });
  const muted = async (u: string) => (await c.query(`select host_muted from public.meeting_mutes where meeting_id='${id}' and user_id='${u}'`)).rows[0]?.host_muted ?? null;
  it("only the host mutes, and only others, and only people who are in the call", async () => {
    expect((await call(a, "meeting_mute", id, b)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(STRANGER, "meeting_mute", id, b)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_mute", id, ADM)).msg).toContain("MEETING_HOST_MUTES_OTHERS");
    expect((await call(ADM, "meeting_mute", id, STRANGER)).msg).toContain("MEETING_INVITEE_NOT_ALLOWED");
    expect((await call(ADM, "meeting_mute", id, a)).msg).toBe("ok"); expect(await muted(a)).toBe(true);
    expect((await c.query(`select muted_by from public.meeting_mutes where meeting_id='${id}' and user_id='${a}'`)).rows[0].muted_by).toBe(ADM);
  });
  it("nobody but the person can clear a mute: the host has no way to, another participant has none, and the table cannot be written", async () => {
    expect((await call(ADM, "meeting_unmute_self", id)).msg).toBe("ok");           // the host's own call touches only the host's own row (there is none)
    expect(await muted(a)).toBe(true);
    expect((await call(b, "meeting_unmute_self", id)).msg).toBe("ok");
    expect(await muted(a)).toBe(true);
    for (const u of [ADM, a, b]) for (const sql of [`update public.meeting_mutes set host_muted=false`, `delete from public.meeting_mutes`, `insert into public.meeting_mutes(meeting_id,user_id,host_muted) values ('${id}','${u}',false)`])
      expect((await as(u, sql)).msg, `${u} ${sql}`).toMatch(/permission denied/);
    expect((await c.query(`select proname from pg_proc where proname like 'meeting_%' and pg_get_functiondef(oid) ilike '%host_muted = false%'`)).rows.map((r) => r.proname)).toEqual(["meeting_unmute_self"]);
    expect((await call(a, "meeting_unmute_self", id)).msg).toBe("ok"); expect(await muted(a)).toBe(false);
  });
  it("mute all mutes everyone in the call except the host and says how many", async () => {
    expect((await call(a, "meeting_mute_all", id)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_mute_all", id)).r).toBe(2);
    expect([await muted(a), await muted(b), await muted(ADM)]).toEqual([true, true, null]);
  });
  it("only people in the call see the mutes", async () => {
    expect(await count(STRANGER, `select 1 from public.meeting_mutes where meeting_id='${id}'`)).toBe(0);
    expect(await count(a, `select 1 from public.meeting_mutes where meeting_id='${id}'`)).toBe(2);
  });
});

describe("scheduling", () => {
  const at = (mins: number) => new Date(Date.now() + mins * 60000).toISOString();
  const sched = (u: string, kind: string, invitees: string[], starts: string[], over: { dur?: number | string; tz?: string; rec?: string; wr?: string } = {}) =>
    create(u, kind, invitees, `, array[${starts.map((s) => `'${s}'::timestamptz`).join(",")}]::timestamptz[], ${over.dur ?? 45}, '${over.tz ?? "America/Edmonton"}', '${over.rec ?? "none"}', ${over.wr ?? "null"}`);
  it("a scheduled meeting keeps its start, length and the organiser's time zone", async () => {
    const r = await sched(ADM, "board", [ADM2], [at(60 * 24)]);
    expect(r.msg).toBe("ok");
    const m = (await c.query(`select starts_at, duration_minutes, timezone, recurrence, series_index from public.meetings where meeting_id='${r.r}'`)).rows[0];
    expect([m.duration_minutes, m.timezone, m.recurrence, m.series_index]).toEqual([45, "America/Edmonton", "none", 1]);
  });
  it("a recurring meeting is a series of meetings, each with its own address, in order, sharing one series", async () => {
    const starts = [60 * 24, 60 * 24 * 8, 60 * 24 * 15, 60 * 24 * 22].map(at);
    const r = await sched(ADM, "admin_employer", [E1], starts, { rec: "weekly" });
    expect(r.msg).toBe("ok");
    const rows = (await c.query(`select meeting_id, series_id, series_index, starts_at from public.meetings where series_id = (select series_id from public.meetings where meeting_id='${r.r}') order by series_index`)).rows;
    expect(rows.length).toBe(4); expect(new Set(rows.map((x) => x.series_id)).size).toBe(1); expect(rows.map((x) => x.series_index)).toEqual([1, 2, 3, 4]);
    expect(new Set(rows.map((x) => x.meeting_id)).size).toBe(4);
    for (let i = 1; i < 4; i++) expect(new Date(rows[i].starts_at) > new Date(rows[i - 1].starts_at)).toBe(true);
    for (const x of rows) expect(await count(E1, `select 1 from public.meetings where meeting_id='${x.meeting_id}'`)).toBe(1);
    expect(rows[0].meeting_id).toBe(r.r);
  });
  it("refuses what makes no sense, with a reason", async () => {
    const ok = at(60 * 24);
    expect((await sched(ADM, "board", [ADM2], [ok, at(60 * 48)], { rec: "none" })).msg).toContain("MEETING_RECURRENCE_INVALID");
    expect((await sched(ADM, "board", [ADM2], [ok], { rec: "yearly" })).msg).toContain("MEETING_RECURRENCE_INVALID");
    expect((await create(ADM, "board", [ADM2], ", null, 60, null, 'weekly'")).msg).toContain("MEETING_RECURRENCE_INVALID");
    expect((await sched(ADM, "board", [ADM2], [at(-600)])).msg).toContain("MEETING_START_IN_THE_PAST");
    expect((await sched(ADM, "board", [ADM2], [at(120), at(60)], { rec: "daily" })).msg).toContain("MEETING_STARTS_OUT_OF_ORDER");
    expect((await sched(ADM, "board", [ADM2], [ok], { dur: 4 })).msg).toContain("MEETING_DURATION_INVALID");
    expect((await sched(ADM, "board", [ADM2], [ok], { dur: 481 })).msg).toContain("MEETING_DURATION_INVALID");
    expect((await sched(ADM, "board", [ADM2], [ok], { tz: "Mars/Olympus" })).msg).toContain("MEETING_TIMEZONE_INVALID");
    const many = Array.from({ length: 27 }, (_, i) => at(60 * 24 * (i + 1)));
    expect((await sched(ADM, "board", [ADM2], many, { rec: "daily" })).msg).toContain("MEETING_TOO_MANY_OCCURRENCES");
    expect((await sched(ADM, "board", [ADM2], many.slice(0, 26), { rec: "daily" })).msg).toBe("ok");
  });
  it("keeps every rule from phase 1 for who may be invited", async () => {
    expect((await sched(E1, "board", [ADM], [at(600)])).msg).toContain("MEETING_");
    expect((await sched(ADM, "admin_employer", [CAND], [at(600)])).msg).toContain("MEETING_INVITEE_NOT_ALLOWED");
    expect((await sched(MENT, "mentor_candidate", [CAND], [at(600)])).msg).toBe("ok");
  });
  it("guests come in from 15 minutes before the start, not earlier; the host any time; and entry closes two hours after the end", async () => {
    const id = (await sched(ADM, "board", [ADM2], [at(60 * 5)])).r as string;
    expect((await call(ADM2, "meeting_request_entry", id)).msg).toContain("MEETING_NOT_STARTED_YET");
    expect((await call(ADM, "meeting_request_entry", id)).r).toBe("admitted");
    await c.query(`update public.meetings set starts_at = now() + interval '10 minutes' where meeting_id='${id}'`);
    expect((await call(ADM2, "meeting_request_entry", id)).r).toBe("admitted");
    const late = (await sched(ADM, "board", [ADM2], [at(60 * 5)])).r as string;
    await c.query(`update public.meetings set starts_at = now() - interval '4 hours' where meeting_id='${late}'`);      // 45 minutes long, started four hours ago: over by 3h15m
    expect((await call(ADM2, "meeting_request_entry", late)).msg).toContain("MEETING_ENTRY_CLOSED");
    await c.query(`update public.meetings set starts_at = now() - interval '2 hours' where meeting_id='${late}'`);
    expect((await call(ADM2, "meeting_request_entry", late)).r).toBe("admitted");
  });
  it("an instant meeting is as it was in phase 1, and the three-argument call still works", async () => {
    const r = await as(ADM, `select public.meeting_create('board', 'Instant', array['${ADM2}']::uuid[]) r`);
    expect(r.msg).toBe("ok");
    expect((await c.query(`select starts_at, series_id from public.meetings where meeting_id='${r.r}'`)).rows[0]).toEqual({ starts_at: null, series_id: null });
  });
});

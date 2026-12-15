/**
 * Phase F: the attendance record (who was in a meeting, from when, for how long; written by the system, kept after the meeting even if the host deletes it) and moving or cancelling a scheduled meeting.
 * Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, EMP: string, STRANGER: string;
const SECRET = "b".repeat(64);
const tag = () => `at-${++seq}`;
const lit = (a: unknown) => (a === null || a === undefined ? "null" : typeof a === "string" ? `'${a.replace(/'/g, "''")}'` : String(a));
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: unknown[]) => as(u, `select public.${fn}(${args.map(lit).join(", ")}) r`);
const guestCall = (g: string, fn: string, ...args: unknown[]) => as(g, `select public.${fn}(${args.map(lit).join(", ")}) r`, "meeting_guest");
const board = async (starts: string | null = null) => { const r = await as(ADM, `select public.meeting_create('board', 'Att', array['${ADM2}'::uuid]::uuid[], ${starts ? `array['${starts}'::timestamptz]` : "null"}, 60, ${starts ? "'UTC'" : "null"}, 'none', false) r`); if (r.msg !== "ok") throw new Error(r.msg); await call(ADM, "meeting_request_entry", r.r);   /* the host comes in, as the app does when they join */ return r.r as string; };
const row = async (id: string, who: string) => (await c.query(`select seconds, left_at is not null as left, last_seen_at, first_joined_at, display_name, is_guest, member_role from public.meeting_attendance where meeting_id='${id}' and person_id='${who}'`)).rows[0];
const ago = (id: string, who: string, s: number) => c.query(`update public.meeting_attendance set last_seen_at = now() - interval '${s} seconds' where meeting_id='${id}' and person_id='${who}'`);
const enter = async (id: string, who: string) => { await call(who, "meeting_request_entry", id); };

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget", "20270275000000_meetings_polls"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); ADM2 = await mkParticipant(c, tag(), "admin"); EMP = await mkParticipant(c, tag(), "employer"); STRANGER = await mkParticipant(c, tag(), "candidate");
});
afterAll(async () => { await c.end(); });

describe("the attendance record", () => {
  it("records the host and an invited person once they are let in, by name, and nothing for someone who is not in", async () => {
    const id = await board();
    expect((await call(ADM, "meeting_attendance_ping", id)).msg).toBe("ok"); expect(await row(id, ADM)).toMatchObject({ display_name: expect.any(String), is_guest: false, member_role: "host", seconds: 0, left: false });
    expect(await row(id, ADM2)).toBeUndefined();                                                     // invited, not yet in the room
    await enter(id, ADM2); await call(ADM2, "meeting_attendance_ping", id); expect(await row(id, ADM2)).toMatchObject({ member_role: "guest" });
    await call(STRANGER, "meeting_attendance_ping", id); expect(await row(id, STRANGER)).toBeUndefined();   // not a member: nothing is recorded, and nothing is said
    expect((await as(null, `select public.meeting_attendance_ping('${id}')`, "anon")).msg).toMatch(/permission denied/);
  });
  it("counts the time between pings, at most 75 seconds at a time, and not time away after leaving", async () => {
    const id = await board(); await call(ADM, "meeting_attendance_ping", id);
    await ago(id, ADM, 30); await call(ADM, "meeting_attendance_ping", id); expect((await row(id, ADM)).seconds).toBeGreaterThanOrEqual(29); expect((await row(id, ADM)).seconds).toBeLessThanOrEqual(32);
    await ago(id, ADM, 3600); await call(ADM, "meeting_attendance_ping", id); expect((await row(id, ADM)).seconds).toBeLessThanOrEqual(32 + 76);        // an hour's gap (a closed laptop) counts as at most 75 seconds
    const before = (await row(id, ADM)).seconds;
    await call(ADM, "meeting_attendance_ping", id, true); expect((await row(id, ADM)).left).toBe(true);
    await ago(id, ADM, 600); await call(ADM, "meeting_attendance_ping", id); const back = await row(id, ADM); expect(back.left).toBe(false); expect(back.seconds).toBe(before);   // the ten minutes away are not counted
  });
  it("records nothing after the meeting has ended", async () => {
    const id = await board(); await call(ADM, "meeting_end", id); await call(ADM, "meeting_attendance_ping", id); expect(await row(id, ADM)).toBeUndefined();
  });
  it("records a guest by the name they gave, once the host lets them in", async () => {
    const o = await as(ADM, `select public.meeting_create_open('Guests', null, 60, null, 'none', true) r`); const id = o.r as string; await call(ADM, "meeting_request_entry", id);
    const tok = (await as(ADM, `select token r from public.meeting_link_get('${id}')`)).r as string;
    const g = (await asService(c, `select guest_id::text r from public.meeting_guest_join('${id}', ${lit(tok)}, 'Guest Gail', ${lit(SECRET)})`)).r as string;
    await guestCall(g, "meeting_attendance_ping", id); expect(await row(id, g)).toBeUndefined();         // still in the waiting room
    await call(ADM, "meeting_admit", id, g); await guestCall(g, "meeting_attendance_ping", id); expect(await row(id, g)).toMatchObject({ display_name: "Guest Gail", is_guest: true });
    const seen = async (u: string, role = "authenticated") => (await as(u, `select count(*)::int r from public.meeting_attendance_list('${id}')`, role)).r;
    await call(ADM, "meeting_attendance_ping", id);
    expect(await seen(ADM)).toBe(2); expect(await seen(STRANGER)).toBe(0); expect((await as(g, `select * from public.meeting_attendance_list('${id}')`, "meeting_guest")).msg).toMatch(/permission denied/);       // accounts in the meeting see it; a guest and an outsider do not
  });
  it("is read directly by no one; the report is for administrators only; the record survives the meeting being deleted", async () => {
    const id = await board(); await call(ADM, "meeting_attendance_ping", id);
    expect((await as(ADM, `select * from public.meeting_attendance`)).msg).toMatch(/permission denied/);
    for (const u of [EMP, STRANGER]) expect((await call(u, "meeting_attendance_report")).msg).toContain("ATTENDANCE_ADMIN_ONLY");
    const rep = async () => (await as(ADM2, `select count(*)::int r from public.meeting_attendance_report() where meeting_id='${id}'`)).r;
    expect(await rep()).toBe(1);
    await call(ADM, "meeting_end", id); await call(ADM, "meeting_delete", id);
    expect((await c.query(`select count(*)::int n from public.meetings where meeting_id='${id}'`)).rows[0].n).toBe(0); expect(await rep()).toBe(1);
    expect((await as(ADM, `select meeting_title r from public.meeting_attendance_report() where meeting_id='${id}'`)).r).toBe("Att");
  });
});

describe("moving and cancelling a scheduled meeting", () => {
  const soon = () => new Date(Date.now() + 86400000).toISOString(), later = () => new Date(Date.now() + 3 * 86400000).toISOString();
  it("the host moves it: the time, length and zone change, the version goes up; nobody else can, and not into the past or for a meeting with no set time", async () => {
    const id = await board(soon()); const v0 = (await c.query(`select schedule_version v from public.meetings where meeting_id='${id}'`)).rows[0].v;
    const t = later(); expect((await call(ADM, "meeting_reschedule", id, t, 30, "Europe/London")).msg).toBe("ok");
    const m = (await c.query(`select starts_at, duration_minutes d, timezone tz, schedule_version v from public.meetings where meeting_id='${id}'`)).rows[0]; expect(new Date(m.starts_at).toISOString()).toBe(t); expect(m).toMatchObject({ d: 30, tz: "Europe/London", v: v0 + 1 });
    for (const u of [ADM2, EMP, STRANGER]) expect((await call(u, "meeting_reschedule", id, t)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_reschedule", id, "2020-01-01T00:00:00Z")).msg).toContain("MEETING_START_IN_THE_PAST");
    expect((await call(ADM, "meeting_reschedule", id, t, 2)).msg).toContain("MEETING_DURATION_INVALID");
    expect((await call(ADM, "meeting_reschedule", id, t, 30, "Mars/Olympus")).msg).toContain("MEETING_TIMEZONE_INVALID");
    expect((await call(ADM, "meeting_reschedule", await board(), t)).msg).toContain("MEETING_NOT_SCHEDULED");
    await call(ADM, "meeting_end", id); expect((await call(ADM, "meeting_reschedule", id, t)).msg).toContain("MEETING_ALREADY_ENDED");
  });
  it("the host cancels a meeting nobody has been in: it ends, is marked cancelled, no summary is made; not by anyone else, not after people were in", async () => {
    const id = await board(soon());
    for (const u of [ADM2, EMP]) expect((await call(u, "meeting_cancel", id)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_cancel", id)).msg).toBe("ok");
    expect((await c.query(`select status, cancelled_at is not null c, wrapup_status w, schedule_version v from public.meetings where meeting_id='${id}'`)).rows[0]).toEqual({ status: "ended", c: true, w: "skipped", v: 1 });
    expect((await call(ADM, "meeting_cancel", id)).msg).toContain("MEETING_ALREADY_ENDED");
    const held = await board(soon()); await call(ADM, "meeting_attendance_ping", held); expect((await call(ADM, "meeting_cancel", held)).msg).toContain("MEETING_ALREADY_HELD");
    expect((await call(ADM, "meeting_cancel", await board())).msg).toContain("MEETING_NOT_SCHEDULED");
  });
});

describe("removing the attendance of a deleted meeting", () => {
  it("only an administrator, only for a meeting that no longer exists, and every use is logged", async () => {
    const id = await board(); await call(ADM, "meeting_attendance_ping", id);
    for (const u of [EMP, STRANGER]) expect((await call(u, "meeting_attendance_forget", id)).msg, u).toContain("ATTENDANCE_ADMIN_ONLY");
    expect((await call(ADM2, "meeting_attendance_forget", id)).msg).toContain("ATTENDANCE_MEETING_STILL_EXISTS");           // the meeting is still there: the record stays
    await call(ADM, "meeting_end", id); expect((await call(ADM2, "meeting_attendance_forget", id)).msg).toContain("ATTENDANCE_MEETING_STILL_EXISTS");
    await call(ADM, "meeting_delete", id);
    expect((await as(null, `select public.meeting_attendance_forget('${id}')`, "anon")).msg).toMatch(/permission denied/);
    expect((await call(ADM2, "meeting_attendance_forget", id)).r).toBe(1);
    expect((await c.query(`select count(*)::int n from public.meeting_attendance where meeting_id='${id}'`)).rows[0].n).toBe(0);
    expect((await c.query(`select done_by::text d, meeting_title t, rows_removed r from public.meeting_attendance_audit where meeting_id='${id}'`)).rows).toEqual([{ d: ADM2, t: "Att", r: 1 }]);
    expect((await call(ADM2, "meeting_attendance_forget", id)).r).toBe(0);                                                  // nothing left: nothing logged again
    expect((await c.query(`select count(*)::int n from public.meeting_attendance_audit where meeting_id='${id}'`)).rows[0].n).toBe(1);
    expect((await as(ADM, `select * from public.meeting_attendance_audit`)).msg).toMatch(/permission denied/);
  });
});

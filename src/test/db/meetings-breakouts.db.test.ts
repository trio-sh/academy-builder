/**
 * Breakout rooms: only the host opens, moves and closes them; people choose a room only if the host allowed it; only people let into the meeting can see or use them (accounts and guests alike); a time limit closes them;
 * closing sends everyone back to the main room. Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, ADM3: string, EMP: string, STRANGER: string;
const SECRET = "c".repeat(64);
const tag = () => `bo-${++seq}`;
const lit = (a: unknown) => (a === null || a === undefined ? "null" : typeof a === "string" ? `'${a.replace(/'/g, "''")}'` : String(a));
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: unknown[]) => as(u, `select public.${fn}(${args.map(lit).join(", ")}) r`);
const callG = (g: string, fn: string, ...args: unknown[]) => as(g, `select public.${fn}(${args.map(lit).join(", ")}) r`, "meeting_guest");
const NAMES = "array['Room 1','Room 2','Room 3']";
const start = (u: string, id: string, assign: Record<string, number> = {}, minutes: number | null = null, choice = false, names = NAMES) => as(u, `select public.meeting_breakout_start('${id}', ${names}, '${JSON.stringify(assign)}'::jsonb, ${minutes === null ? "null" : minutes}, ${choice}) r`);
const room = async (id: string, u: string) => (await c.query(`select room from public.meeting_breakout_assignments where meeting_id='${id}' and user_id='${u}'`)).rows[0]?.room ?? null;
const bo = async (id: string) => (await c.query(`select status, allow_choice, round, ends_at from public.meeting_breakouts where meeting_id='${id}'`)).rows[0];
const meeting = async () => {
  const r = await as(ADM, `select public.meeting_create('board', 'BO', array['${ADM2}'::uuid, '${ADM3}'::uuid]::uuid[], null, 60, null, 'none', false) r`); if (r.msg !== "ok") throw new Error(r.msg); const id = r.r as string;
  for (const u of [ADM, ADM2, ADM3]) await call(u, "meeting_request_entry", id);
  return id;
};

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget", "20270272000000_meeting_breakouts"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); ADM2 = await mkParticipant(c, tag(), "admin"); ADM3 = await mkParticipant(c, tag(), "admin"); EMP = await mkParticipant(c, tag(), "employer"); STRANGER = await mkParticipant(c, tag(), "candidate");
});
afterAll(async () => { await c.end(); });

describe("opening the rooms", () => {
  it("the host opens them with names, assignments, a time limit and the choice setting; people not listed stay in the main room", async () => {
    const id = await meeting(); expect((await start(ADM, id, { [ADM2]: 1, [ADM3]: 2 }, 15, true)).msg).toBe("ok");
    expect(await bo(id)).toMatchObject({ status: "open", allow_choice: true, round: 1 }); expect(new Date((await bo(id)).ends_at).getTime()).toBeGreaterThan(Date.now() + 14 * 60000);
    expect([await room(id, ADM2), await room(id, ADM3), await room(id, ADM)]).toEqual([1, 2, null]);
    expect((await c.query(`select room_names n from public.meeting_breakouts where meeting_id='${id}'`)).rows[0].n).toEqual(["Room 1", "Room 2", "Room 3"]);
  });
  it("only the host; only 2 to 10 rooms with names of 1 to 40 characters; a limit of 1 to 120 minutes; only people who are in the meeting, in rooms that exist; not once the meeting has ended", async () => {
    const id = await meeting();
    for (const u of [ADM2, EMP, STRANGER]) expect((await start(u, id)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await start(ADM, id, {}, null, false, "array['Only one']")).msg).toContain("BREAKOUT_ROOM_COUNT_INVALID");
    expect((await start(ADM, id, {}, null, false, `array[${Array.from({ length: 11 }, (_, i) => `'R${i}'`).join(",")}]`)).msg).toContain("BREAKOUT_ROOM_COUNT_INVALID");
    expect((await start(ADM, id, {}, null, false, "array['A','   ']")).msg).toContain("BREAKOUT_ROOM_NAME_INVALID"); expect((await start(ADM, id, {}, null, false, `array['A','${"x".repeat(41)}']`)).msg).toContain("BREAKOUT_ROOM_NAME_INVALID");
    expect((await start(ADM, id, {}, 0)).msg).toContain("BREAKOUT_MINUTES_INVALID"); expect((await start(ADM, id, {}, 121)).msg).toContain("BREAKOUT_MINUTES_INVALID");
    expect((await start(ADM, id, { [ADM2]: 4 })).msg).toContain("BREAKOUT_ASSIGN_INVALID"); expect((await start(ADM, id, { [ADM2]: 0 })).msg).toContain("BREAKOUT_ASSIGN_INVALID"); expect((await start(ADM, id, { notauuid: 1 })).msg).toContain("BREAKOUT_ASSIGN_INVALID");
    expect((await start(ADM, id, { [STRANGER]: 1 })).msg).toContain("BREAKOUT_PERSON_NOT_IN_MEETING");
    expect(await bo(id)).toBeUndefined();                                                              // nothing half-made
    await call(ADM, "meeting_end", id); expect((await start(ADM, id)).msg).toContain("MEETING_ALREADY_ENDED");
  });
  it("opening again starts a new round and puts everyone back in the main room first", async () => {
    const id = await meeting(); await start(ADM, id, { [ADM2]: 3 }); await start(ADM, id, { [ADM3]: 1 });
    expect((await bo(id)).round).toBe(2); expect([await room(id, ADM2), await room(id, ADM3)]).toEqual([null, 1]);
  });
});

describe("who can see them, move, choose and close", () => {
  it("people let into the meeting read the rooms and the assignments; a person still waiting and an outsider read nothing", async () => {
    const id = await meeting(); await start(ADM, id, { [ADM2]: 1 });
    const seen = async (u: string) => (await as(u, `select (select count(*) from public.meeting_breakouts where meeting_id='${id}')::int b, (select count(*) from public.meeting_breakout_assignments where meeting_id='${id}')::int a`)).rows[0];
    expect(await seen(ADM2)).toEqual({ b: 1, a: 1 }); expect(await seen(STRANGER)).toEqual({ b: 0, a: 0 }); expect(await seen(EMP)).toEqual({ b: 0, a: 0 });
    expect((await as(ADM2, `insert into public.meeting_breakout_assignments(meeting_id, user_id, room) values ('${id}', '${ADM2}', 2)`)).msg).toMatch(/permission denied/);        // never written directly
    expect((await as(ADM2, `update public.meeting_breakouts set status='closed' where meeting_id='${id}'`)).msg).toMatch(/permission denied/);
  });
  it("the host moves a person to a room or back to the main room; nobody else can; only while the rooms are open", async () => {
    const id = await meeting(); expect((await call(ADM, "meeting_breakout_move", id, ADM2, 1)).msg).toContain("BREAKOUT_NOT_OPEN");
    await start(ADM, id); expect((await call(ADM, "meeting_breakout_move", id, ADM2, 3)).msg).toBe("ok"); expect(await room(id, ADM2)).toBe(3);
    expect((await call(ADM, "meeting_breakout_move", id, ADM2, null)).msg).toBe("ok"); expect(await room(id, ADM2)).toBeNull(); expect((await call(ADM, "meeting_breakout_move", id, ADM, 2)).msg).toBe("ok"); expect(await room(id, ADM)).toBe(2);   // the host can go to a room too
    for (const u of [ADM2, EMP]) expect((await call(u, "meeting_breakout_move", id, ADM3, 1)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_breakout_move", id, ADM2, 9)).msg).toContain("BREAKOUT_ASSIGN_INVALID"); expect((await call(ADM, "meeting_breakout_move", id, STRANGER, 1)).msg).toContain("BREAKOUT_PERSON_NOT_IN_MEETING");
  });
  it("people choose their own room only if the host allowed it (the host always may), only in a room that exists, only while open and before the time is up, only if they are in the meeting", async () => {
    const id = await meeting(); await start(ADM, id, {}, null, false);
    expect((await call(ADM2, "meeting_breakout_choose", id, 1)).msg).toContain("BREAKOUT_CHOICE_NOT_ALLOWED"); expect((await call(ADM, "meeting_breakout_choose", id, 1)).msg).toBe("ok");
    await start(ADM, id, {}, null, true); expect((await call(ADM2, "meeting_breakout_choose", id, 2)).msg).toBe("ok"); expect(await room(id, ADM2)).toBe(2);
    expect((await call(ADM2, "meeting_breakout_choose", id, null)).msg).toBe("ok"); expect(await room(id, ADM2)).toBeNull();
    expect((await call(ADM2, "meeting_breakout_choose", id, 7)).msg).toContain("BREAKOUT_ASSIGN_INVALID"); expect((await call(STRANGER, "meeting_breakout_choose", id, 1)).msg).toContain("BREAKOUT_PERSON_NOT_IN_MEETING");
    await c.query(`update public.meeting_breakouts set ends_at = now() - interval '1 second' where meeting_id='${id}'`); expect((await call(ADM2, "meeting_breakout_choose", id, 1)).msg).toContain("BREAKOUT_NOT_OPEN");        // time is up
    const closed = await meeting(); expect((await call(ADM2, "meeting_breakout_choose", closed, 1)).msg).toContain("BREAKOUT_NOT_OPEN");
  });
  it("closing sends everyone back to the main room; only the host closes; closing twice is harmless", async () => {
    const id = await meeting(); await start(ADM, id, { [ADM2]: 1, [ADM3]: 2 });
    for (const u of [ADM2, EMP]) expect((await call(u, "meeting_breakout_close", id)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await call(ADM, "meeting_breakout_close", id)).msg).toBe("ok"); expect((await bo(id)).status).toBe("closed"); expect([await room(id, ADM2), await room(id, ADM3)]).toEqual([null, null]);
    expect((await call(ADM, "meeting_breakout_close", id)).msg).toBe("ok");
  });
  it("when the time limit has passed anyone in the meeting can close the rooms; before that, or for an outsider, nothing happens", async () => {
    const id = await meeting(); await start(ADM, id, { [ADM2]: 1 }, 5);
    expect((await call(ADM2, "meeting_breakout_expire", id)).r).toBe(false); expect((await bo(id)).status).toBe("open");           // not yet
    await c.query(`update public.meeting_breakouts set ends_at = now() - interval '1 second' where meeting_id='${id}'`);
    expect((await call(STRANGER, "meeting_breakout_expire", id)).r).toBe(false); expect((await bo(id)).status).toBe("open");        // an outsider cannot
    expect((await call(ADM3, "meeting_breakout_expire", id)).r).toBe(true); expect((await bo(id)).status).toBe("closed"); expect(await room(id, ADM2)).toBeNull();
    expect((await call(ADM3, "meeting_breakout_expire", id)).r).toBe(false);
    const noLimit = await meeting(); await start(ADM, noLimit); expect((await call(ADM3, "meeting_breakout_expire", noLimit)).r).toBe(false);         // no limit set: never expires
  });
});

describe("guests and the end of the meeting", () => {
  it("a guest who has been let in sees the rooms and can choose or expire, but cannot open, move or close them; one still waiting sees nothing", async () => {
    const o = await as(ADM, `select public.meeting_create_open('BO guests', null, 60, null, 'none', true) r`); const id = o.r as string; await call(ADM, "meeting_request_entry", id);
    const tok = (await as(ADM, `select token r from public.meeting_link_get('${id}')`)).r as string;
    const g = (await asService(c, `select guest_id::text r from public.meeting_guest_join('${id}', ${lit(tok)}, 'Guest Gail', ${lit(SECRET)})`)).r as string;
    await as(ADM, `select public.meeting_breakout_start('${id}', ${NAMES}, '{}'::jsonb, null, true) r`);
    const seen = async () => (await as(g, `select count(*)::int r from public.meeting_breakouts where meeting_id='${id}'`, "meeting_guest")).r;
    expect(await seen()).toBe(0);                                                                       // waiting in the waiting room
    await call(ADM, "meeting_admit", id, g); expect(await seen()).toBe(1);
    expect((await callG(g, "meeting_breakout_choose", id, 2)).msg).toBe("ok"); expect(await room(id, g)).toBe(2);
    expect((await callG(g, "meeting_breakout_expire", id)).r).toBe(false);
    expect((await as(g, `select public.meeting_breakout_start('${id}', ${NAMES}) r`, "meeting_guest")).msg).toMatch(/permission denied/); expect((await as(g, `select public.meeting_breakout_close('${id}') r`, "meeting_guest")).msg).toMatch(/permission denied/);
    expect((await as(g, `select public.meeting_breakout_move('${id}', '${g}', 1) r`, "meeting_guest")).msg).toMatch(/permission denied/);
    expect((await as(null, `select public.meeting_breakout_expire('${id}')`, "anon")).msg).toMatch(/permission denied/);
  });
  it("the rooms go with the meeting when it is deleted", async () => {
    const id = await meeting(); await start(ADM, id, { [ADM2]: 1 }); await call(ADM, "meeting_end", id); await call(ADM, "meeting_delete", id);
    expect((await c.query(`select (select count(*) from public.meeting_breakouts where meeting_id='${id}')::int b, (select count(*) from public.meeting_breakout_assignments where meeting_id='${id}')::int a`)).rows[0]).toEqual({ b: 0, a: 0 });
  });
});

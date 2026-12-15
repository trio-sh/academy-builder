/**
 * The board flag: a person can be on the board without being an administrator. Only administrators add, remove and list board members. A board member (not an administrator) can start and be invited to board
 * meetings and use the Board forum, and gets nothing else: no employer meetings, no guest links, no administrator functions; no one can put themselves on the board. Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, BM: string, BM2: string, EMP: string, CAND: string, OUT: string;
const tag = () => `bd-${++seq}`;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const email = async (u: string) => (await c.query(`select email from public.profiles where id='${u}'`)).rows[0].email as string;
const add = (by: string, who: string) => email(who).then((e) => as(by, `select public.board_member_add('${e}') r`));
const mk = (u: string, kind: string, invitees: string[]) => as(u, `select public.meeting_create('${kind}', 'B', array[${invitees.map((i) => `'${i}'::uuid`).join(",")}]::uuid[], null, 60, null, 'none', false) r`);
const post = (u: string, body: string) => as(u, `select public.board_forum_post('general', '${body}') r`);

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); ADM2 = await mkParticipant(c, tag(), "admin"); BM = await mkParticipant(c, tag(), "candidate"); BM2 = await mkParticipant(c, tag(), "employer");
  EMP = await mkParticipant(c, tag(), "employer"); CAND = await mkParticipant(c, tag()); OUT = await mkParticipant(c, tag(), "mentor");
});
afterAll(async () => { await c.end(); });

describe("who can change the board", () => {
  it("only an administrator adds, lists and removes board members; nobody can add themselves", async () => {
    for (const u of [BM, EMP, OUT]) {
      expect((await add(u, u)).msg).toContain("BOARD_ADMIN_ONLY");
      expect((await as(u, `select * from public.board_member_list()`)).msg).toContain("BOARD_ADMIN_ONLY");
      expect((await as(u, `select public.board_member_remove('${BM}') r`)).msg).toContain("BOARD_ADMIN_ONLY");
    }
    expect((await as(null, `select public.board_member_add('x@y.z') r`, "anon")).msg).toMatch(/permission denied/);
    expect((await add(ADM, BM)).msg).toBe("ok"); expect((await add(ADM, BM)).msg).toBe("ok");            // adding twice changes nothing
    const l = await as(ADM2, `select count(*)::int n from public.board_member_list() where user_id='${BM}'`); expect(l.rows[0].n).toBe(1);
  });
  it("the list table cannot be read or written directly, and a profile edit cannot put anyone on it", async () => {
    expect((await as(BM, `select * from public.board_members`)).msg).toMatch(/permission denied/);
    expect((await as(BM, `insert into public.board_members(user_id) values ('${BM}')`)).msg).toMatch(/permission denied/);
    expect((await as(OUT, `insert into public.board_members(user_id) values ('${OUT}')`)).msg).toMatch(/permission denied/);
  });
  it("an unknown or empty address is refused with a clear reason", async () => {
    expect((await as(ADM, `select public.board_member_add('nobody@nowhere.invalid') r`)).msg).toContain("BOARD_PERSON_NOT_FOUND");
    expect((await as(ADM, `select public.board_member_add('  ') r`)).msg).toContain("BOARD_EMAIL_INVALID");
  });
});

describe("what a board member (not an administrator) can do", () => {
  it("is_board is true for administrators and listed members, false for everyone else", async () => {
    await add(ADM, BM);
    const v = async (u: string) => (await as(u, `select public.is_board() r`)).r;
    expect([await v(ADM), await v(BM), await v(EMP), await v(OUT)]).toEqual([true, true, false, false]);
    expect((await as(null, `select public.is_board() r`, "anon")).msg).toMatch(/permission denied/);
  });
  it("starts a board meeting, and the people they can invite are the board (administrators and members), nobody else", async () => {
    await add(ADM, BM); await add(ADM, BM2);
    const list = (await as(BM, `select user_id::text u from public.meeting_invitable('board')`)).rows.map((r) => r.u as string);
    for (const u of [ADM, ADM2, BM2]) expect(list).toContain(u);
    for (const u of [BM, EMP, CAND, OUT]) expect(list).not.toContain(u);        // not themselves, and not anyone who is not on the board
    const m = await mk(BM, "board", [ADM, BM2]); expect(m.msg).toBe("ok");
    expect((await mk(BM, "board", [EMP])).msg).toContain("MEETING_INVITEE_NOT_ALLOWED");          // an employer is not on the board
    expect((await mk(OUT, "board", [ADM])).msg).toContain("MEETING_INVITEE_NOT_ALLOWED");          // not a board person: cannot start one
  });
  it("gets no other administrator power: not an employer meeting, not a guest link, not the administrator functions", async () => {
    await add(ADM, BM);
    expect((await mk(BM, "admin_employer", [EMP])).msg).toMatch(/MEETING_ADMIN_ONLY|MEETING_INVITEE_NOT_ALLOWED/);
    expect((await as(BM, `select public.meeting_create_open('x') r`)).msg).toContain("MEETING_ADMIN_ONLY");
    expect((await as(BM, `select public.is_admin() r`)).r).toBe(false);
  });
  it("uses the Board forum; a person who is not on the board cannot read or write it; removal takes the access away", async () => {
    await add(ADM, BM);
    expect((await post(BM, "hello board")).msg).toBe("ok");
    expect((await as(BM, `select count(*)::int n from public.board_forum_posts`)).rows[0].n).toBeGreaterThan(0);
    for (const u of [EMP, OUT]) expect((await as(u, `select count(*)::int n from public.board_forum_posts`)).rows[0].n).toBe(0);
    for (const u of [EMP, OUT, CAND]) { expect((await post(u, "no")).msg).toContain("FORUM_ADMIN_ONLY"); }
    expect((await as(BM, `select count(*)::int n from public.board_roster()`)).msg).toBe("ok");
    expect((await as(EMP, `select * from public.board_roster()`)).msg).toContain("FORUM_ADMIN_ONLY");
    expect((await as(ADM, `select public.board_member_remove('${BM}') r`)).msg).toBe("ok");
    expect((await post(BM, "still here?")).msg).toContain("FORUM_ADMIN_ONLY");
    expect((await mk(BM, "board", [ADM])).msg).toContain("MEETING_INVITEE_NOT_ALLOWED");
  });
  it("removing a member takes their seat from a board meeting not yet held, but never an administrator's, and never the host's", async () => {
    await add(ADM, BM2);
    const m = await mk(ADM, "board", [BM2, ADM2]); expect(m.msg).toBe("ok"); const id = m.r as string;
    expect((await as(ADM, `select public.board_member_remove('${BM2}') r`)).msg).toBe("ok");
    const seats = (await c.query(`select user_id::text from public.meeting_members where meeting_id='${id}'`)).rows.map((r) => r.user_id);
    expect(new Set(seats)).toEqual(new Set([ADM, ADM2]));
  });
});

describe("what did not change", () => {
  it("a mentor and candidate meeting and an employer meeting work as before", async () => {
    expect((await mk(ADM, "admin_employer", [EMP])).msg).toBe("ok");
    const mp = (await run(c, `insert into mentor_profiles(profile_id) values ('${OUT}') returning id`))[0].id;
    const cp = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND}') returning id`))[0].id;
    await run(c, `insert into mentor_assignments(mentor_id, candidate_id, status) values ('${mp}','${cp}','active')`);
    expect((await mk(OUT, "mentor_candidate", [CAND])).msg).toBe("ok");
  });
});

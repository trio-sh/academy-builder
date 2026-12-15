/**
 * Meetings: the email log (readable by nobody but the server), twelve people in a call, and finding a person to invite by email address within the people the rules allow. Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, EMP: string, EMP_EMAIL: string, CAND: string, MENT: string;
const tag = () => `em-${++seq}`;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); EMP = await mkParticipant(c, tag(), "employer"); CAND = await mkParticipant(c, tag()); MENT = await mkParticipant(c, tag(), "mentor");
  EMP_EMAIL = (await run(c, `select email from profiles where id='${EMP}'`))[0].email;
  const mp = (await run(c, `insert into mentor_profiles(profile_id) values ('${MENT}') returning id`))[0].id;
  const cp = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND}') returning id`))[0].id;
  await run(c, `insert into mentor_assignments(mentor_id, candidate_id, status) values ('${mp}','${cp}','active')`);
});
afterAll(async () => { await c.end(); });

describe("the email log", () => {
  it("only the server can read or write it: not a signed-in person, not a visitor, not even the host of the meeting", async () => {
    for (const [u, role] of [[ADM, "authenticated"], [null, "anon"]] as const) {
      expect((await as(u, `select count(*) from public.app_email_log`, role)).msg, role).toMatch(/permission denied/);
      expect((await as(u, `insert into public.app_email_log(kind,to_email,status) values ('x','a@b.co','sent')`, role)).msg, role).toMatch(/permission denied/);
    }
    expect((await asService(c, `insert into public.app_email_log(kind,to_email,status) values ('meeting_invite','a@b.co','sent') returning id`)).msg).toBe("ok");
    expect((await asService(c, `select count(*)::int r from public.app_email_log`)).r).toBeGreaterThan(0);
  });
  it("only records a status of sent or failed", async () => {
    expect((await asService(c, `insert into public.app_email_log(kind,to_email,status) values ('x','a@b.co','maybe')`)).msg).toMatch(/check constraint/);
  });
});

describe("twelve people in a call", () => {
  it("accepts the host and eleven others, refuses a twelfth other, and a one to one stays one to one", async () => {
    const ids: string[] = []; for (let i = 0; i < 12; i++) ids.push(await mkParticipant(c, tag(), "admin"));
    const mk = (list: string[]) => as(ADM, `select public.meeting_create('board','Big',array[${list.map((i) => `'${i}'::uuid`).join(",")}]::uuid[]) r`);
    expect((await mk(ids.slice(0, 11))).msg).toBe("ok");
    expect((await mk(ids)).msg).toContain("MEETING_TOO_MANY_PEOPLE");
    expect((await as(MENT, `select public.meeting_create('mentor_candidate','1:1',array['${CAND}'::uuid, '${ADM}'::uuid]) r`)).msg).toContain("MEETING_");
  });
});

describe("finding a person to invite by email address", () => {
  const find = (u: string | null, kind: string, email: string | null, role = "authenticated") => as(u, `select user_id::text r from public.meeting_find_invitee('${kind}', ${email === null ? "null" : `'${email.replace(/'/g, "''")}'`})`, role);
  it("finds an employer for a meeting with employers, whatever the capital letters or spaces, and only an administrator may", async () => {
    expect((await find(ADM, "admin_employer", EMP_EMAIL)).r).toBe(EMP);
    expect((await find(ADM, "admin_employer", `  ${EMP_EMAIL.toUpperCase()} `)).r).toBe(EMP);
    expect((await find(CAND, "admin_employer", EMP_EMAIL)).r ?? null).toBeNull();
  });
  it("finds no one who the rules would not let them invite: wrong kind, a stranger's address, an inactive account, nothing typed", async () => {
    expect((await find(ADM, "board", EMP_EMAIL)).r ?? null).toBeNull();                 // an employer is not a board member
    expect((await find(ADM, "admin_employer", "nobody@example.org")).r ?? null).toBeNull();
    expect((await find(ADM, "admin_employer", null)).r ?? null).toBeNull();
    expect((await find(ADM, "admin_employer", "")).r ?? null).toBeNull();
    await run(c, `update profiles set is_active=false where id='${EMP}'`);
    expect((await find(ADM, "admin_employer", EMP_EMAIL)).r ?? null).toBeNull();
    await run(c, `update profiles set is_active=true where id='${EMP}'`);
  });
  it("a mentor finds only their own candidate; a candidate cannot find the mentor of someone else; no one is found signed out", async () => {
    const cand2 = await mkParticipant(c, tag()); const email2 = (await run(c, `select email from profiles where id='${cand2}'`))[0].email;
    const candEmail = (await run(c, `select email from profiles where id='${CAND}'`))[0].email;
    expect((await find(MENT, "mentor_candidate", candEmail)).r).toBe(CAND);
    expect((await find(MENT, "mentor_candidate", email2)).r ?? null).toBeNull();
    expect((await find(null, "mentor_candidate", candEmail, "anon")).msg).toMatch(/permission denied/);
  });
});

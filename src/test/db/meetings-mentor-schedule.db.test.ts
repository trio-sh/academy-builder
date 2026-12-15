/**
 * The mentor's "Schedule a session" button makes this exact call: a one to one mentor and candidate meeting, scheduled (once or repeating) for the candidate of an active assignment, host the mentor, waiting room off.
 * Only the mentor of an active assignment can do it, for that candidate only. Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let MENT: string, MENT2: string, CAND: string, CAND_PENDING: string, EMP: string;
const tag = () => `ms-${++seq}`;
const as = (u: string, sql: string) => asRole(c, "authenticated", u, sql);
const starts = (n: number) => `array[${Array.from({ length: n }, (_, i) => `'${new Date(Date.now() + (i + 1) * 7 * 86400000).toISOString()}'::timestamptz`).join(",")}]`;
const schedule = (who: string, invitee: string, n: number) => as(who, `select public.meeting_create('mentor_candidate', 'Session', array['${invitee}'::uuid]::uuid[], ${starts(n)}, 45, 'America/Toronto', '${n > 1 ? "weekly" : "none"}', false) r`);

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  MENT = await mkParticipant(c, tag(), "mentor"); MENT2 = await mkParticipant(c, tag(), "mentor"); CAND = await mkParticipant(c, tag()); CAND_PENDING = await mkParticipant(c, tag()); EMP = await mkParticipant(c, tag(), "employer");
  const mp = (await run(c, `insert into mentor_profiles(profile_id) values ('${MENT}') returning id`))[0].id; await run(c, `insert into mentor_profiles(profile_id) values ('${MENT2}')`);
  const cp = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND}') returning id`))[0].id;
  const cp2 = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND_PENDING}') returning id`))[0].id;
  await run(c, `insert into mentor_assignments(mentor_id, candidate_id, status) values ('${mp}','${cp}','active'), ('${mp}','${cp2}','pending')`);
});
afterAll(async () => { await c.end(); });

describe("a mentor schedules a session with their candidate", () => {
  it("one session, and a weekly series of three: the mentor hosts, the candidate is invited, times and length are kept, the waiting room is off", async () => {
    const one = await schedule(MENT, CAND, 1); expect(one.msg).toBe("ok");
    const m = (await c.query(`select kind, host_id::text h, waiting_room w, duration_minutes d, timezone tz, starts_at from public.meetings where meeting_id='${one.r}'`)).rows[0];
    expect(m).toMatchObject({ kind: "mentor_candidate", h: MENT, w: false, d: 45, tz: "America/Toronto" }); expect(m.starts_at).not.toBeNull();
    const seats = (await c.query(`select user_id::text u, member_role r from public.meeting_members where meeting_id='${one.r}' order by 2`)).rows; expect(seats).toEqual([{ u: CAND, r: "guest" }, { u: MENT, r: "host" }]);
    const series = await schedule(MENT, CAND, 3); expect(series.msg).toBe("ok");
    expect((await c.query(`select count(*)::int n from public.meetings where series_id = (select series_id from public.meetings where meeting_id='${series.r}')`)).rows[0].n).toBe(3);
  });
  it("is refused for a candidate whose assignment is not active, for another mentor's candidate, and for anyone who is not a candidate of theirs", async () => {
    for (const [who, inv] of [[MENT, CAND_PENDING], [MENT2, CAND], [MENT, EMP], [MENT, MENT2]] as const) expect((await schedule(who, inv, 1)).msg, `${who} -> ${inv}`).toContain("MEETING_INVITEE_NOT_ALLOWED");
  });
  it("is one to one: two candidates in one session are refused", async () => {
    expect((await as(MENT, `select public.meeting_create('mentor_candidate', 'x', array['${CAND}'::uuid, '${CAND_PENDING}'::uuid]::uuid[]) r`)).msg).toContain("MEETING_");
  });
});

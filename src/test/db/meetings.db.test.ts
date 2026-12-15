/**
 * Meetings, phase 1. Who may be in a meeting is decided in the database: every kind has its own rule for who may create it and who may be invited, only members see a meeting or its
 * chat, only members of an open meeting may use its realtime channel, only the host ends or deletes it, and nothing is written except through the functions.
 * Synthetic people; throwaway database only. The throwaway database has no realtime schema, so the test stands one up (a messages table and the topic function) to run the channel policies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let A1: string, A2: string, EMP1: string, EMP2: string, MENT: string, CAND: string, CAND2: string, MENT2: string, STRANGER: string;
const tag = () => `mt-${++seq}`;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const create = (u: string, kind: string, title: string, invitees: string[]) => as(u, `select public.meeting_create('${kind}', '${title.replace(/'/g, "''")}', array[${invitees.map((i) => `'${i}'::uuid`).join(",")}]::uuid[]) r`);
/** a meeting with everyone let in (phase 2 adds admission; these tests are about membership and the channel, not about being let in) */
const mk = async (u: string, kind: string, invitees: string[]) => {
  const r = await create(u, kind, "A meeting", invitees); if (r.msg !== "ok") throw new Error(r.msg);
  for (const who of [u, ...invitees]) { const e = await as(who, `select public.meeting_request_entry('${r.r}')`); if (e.msg !== "ok") throw new Error(e.msg); }
  return r.r as string;
};
const count = async (u: string | null, sql: string, role = "authenticated") => { const r = await as(u, `select count(*)::int r from (${sql}) q`, role); return r.msg === "ok" ? (r.r as number) : -1; };
const invitable = async (u: string, kind: string) => (await as(u, `select user_id::text r from public.meeting_invitable('${kind}')`)).rows.map((x) => x.r).sort();

/** a statement as a signed-in person on one realtime topic (the realtime server sets the topic for each message it authorises) */
async function onTopic(u: string, topic: string, sql: string) {
  await c.query("begin"); let msg = "ok"; let rows: any[] = [];
  try {
    await c.query("set local role authenticated");
    await c.query(`select set_config('request.jwt.claims', '${JSON.stringify({ role: "authenticated", sub: u })}', true), set_config('request.jwt.claim.sub', '${u}', true), set_config('realtime.topic', '${topic}', true)`);
    rows = (await c.query(sql)).rows;
  } catch (e: any) { msg = e.message; }
  await c.query(msg === "ok" ? "commit" : "rollback");
  return { msg, rows, r: rows[0]?.r };
}

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security;
    grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget", "20270272000000_meeting_breakouts"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  A1 = await mkParticipant(c, tag(), "admin"); A2 = await mkParticipant(c, tag(), "admin");
  EMP1 = await mkParticipant(c, tag(), "employer"); EMP2 = await mkParticipant(c, tag(), "employer");
  MENT = await mkParticipant(c, tag(), "mentor"); MENT2 = await mkParticipant(c, tag(), "mentor");
  CAND = await mkParticipant(c, tag()); CAND2 = await mkParticipant(c, tag()); STRANGER = await mkParticipant(c, tag());
  const mp = (await run(c, `insert into mentor_profiles(profile_id) values ('${MENT}') returning id`))[0].id;
  await run(c, `insert into mentor_profiles(profile_id) values ('${MENT2}')`);
  const cp = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND}') returning id`))[0].id;
  const cp2 = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND2}') returning id`))[0].id;
  await run(c, `insert into candidate_profiles(profile_id) values ('${STRANGER}')`);
  await run(c, `insert into mentor_assignments(mentor_id, candidate_id, status) values ('${mp}','${cp}','active')`);
  await run(c, `insert into mentor_assignments(mentor_id, candidate_id, status) values ('${mp}','${cp2}','pending')`);   // not active: no meeting
});
afterAll(async () => { await c.end(); });

describe("who may create which kind, and invite whom", () => {
  it("board: an administrator meets administrators", async () => {
    expect((await create(A1, "board", "Board", [A2])).msg).toBe("ok");
    for (const bad of [[EMP1], [CAND], [A2, EMP1]]) expect((await create(A1, "board", "Board", bad)).msg, bad.join()).toContain("MEETING_INVITEE_NOT_ALLOWED");
  });
  it("board: nobody but an administrator can create one, even with administrators to invite", async () => {
    for (const u of [EMP1, MENT, CAND]) expect((await create(u, "board", "Board", [A1])).msg).toContain("MEETING_");
  });
  it("admin_employer: an administrator meets employers", async () => {
    expect((await create(A1, "admin_employer", "With employers", [EMP1, EMP2])).msg).toBe("ok");
    for (const bad of [[CAND], [A2], [EMP1, MENT]]) expect((await create(A1, "admin_employer", "x", bad)).msg, bad.join()).toContain("MEETING_INVITEE_NOT_ALLOWED");
    for (const u of [EMP1, MENT, CAND]) expect((await create(u, "admin_employer", "x", [A1])).msg).toContain("MEETING_");
  });
  it("mentor_candidate: only the two sides of an active assignment, either one creating", async () => {
    expect((await create(MENT, "mentor_candidate", "Check-in", [CAND])).msg).toBe("ok");
    expect((await create(CAND, "mentor_candidate", "Check-in", [MENT])).msg).toBe("ok");
    for (const [u, inv] of [[MENT, STRANGER], [MENT2, CAND], [CAND, MENT2], [STRANGER, MENT], [MENT, CAND2], [A1, MENT], [A1, CAND], [EMP1, MENT]] as const)
      expect((await create(u, "mentor_candidate", "x", [inv])).msg, `${u} -> ${inv}`).toContain("MEETING_");
  });
  it("mentor_candidate is one to one", async () => {
    expect((await create(MENT, "mentor_candidate", "x", [CAND, CAND2])).msg).toContain("MEETING_");
  });
  it("needs someone to meet, no more than eleven others, a real kind and a title", async () => {
    expect((await create(A1, "board", "x", [])).msg).toContain("MEETING_NEEDS_SOMEONE_TO_MEET");
    expect((await create(A1, "board", "x", [A1])).msg).toContain("MEETING_NEEDS_SOMEONE_TO_MEET");
    const many: string[] = []; for (let i = 0; i < 12; i++) many.push(await mkParticipant(c, tag(), "admin"));
    expect((await create(A1, "board", "x", many)).msg).toContain("MEETING_TOO_MANY_PEOPLE");
    expect((await create(A1, "board", "x", many.slice(0, 11))).msg).toBe("ok");
    expect((await create(A1, "party", "x", [A2])).msg).toContain("MEETING_KIND_UNKNOWN");
    expect((await create(A1, "board", "   ", [A2])).msg).toContain("MEETING_TITLE_INVALID");
    expect((await create(A1, "board", "t".repeat(121), [A2])).msg).toContain("MEETING_TITLE_INVALID");
  });
  it("a person asked twice is counted once", async () => {
    const id = await mk(A1, "board", [A2, A2]);
    expect(await count(A1, `select 1 from public.meeting_members where meeting_id='${id}'`)).toBe(2);
  });
  it("a signed-out visitor cannot create or list", async () => {
    expect((await as(null, `select public.meeting_create('board','x',array['${A1}']::uuid[])`, "anon")).msg).toMatch(/permission denied/);
    expect((await as(null, `select * from public.meeting_invitable('board')`, "anon")).msg).toMatch(/permission denied/);
  });
});

describe("the list a screen may offer", () => {
  it("is exactly what creation would accept", async () => {
    expect(await invitable(A1, "board")).toContain(A2); expect(await invitable(A1, "board")).not.toContain(A1);
    expect(await invitable(A1, "board")).not.toContain(EMP1);
    expect(await invitable(A1, "admin_employer")).toEqual(expect.arrayContaining([EMP1, EMP2])); expect(await invitable(A1, "admin_employer")).not.toContain(A2);
    expect(await invitable(MENT, "mentor_candidate")).toEqual([CAND]);       // not the candidate whose assignment is only pending
    expect(await invitable(CAND, "mentor_candidate")).toEqual([MENT]);
    expect(await invitable(MENT2, "mentor_candidate")).toEqual([]); expect(await invitable(STRANGER, "mentor_candidate")).toEqual([]);
    for (const u of [EMP1, MENT, CAND]) { expect(await invitable(u, "board")).toEqual([]); expect(await invitable(u, "admin_employer")).toEqual([]); }
  });
  it("leaves out people who are not active", async () => {
    const gone = await mkParticipant(c, tag(), "admin"); await run(c, `update profiles set is_active = false where id = '${gone}'`);
    expect(await invitable(A1, "board")).not.toContain(gone);
  });
});

describe("who sees what", () => {
  let id: string;
  beforeAll(async () => { id = await mk(MENT, "mentor_candidate", [CAND]); await as(MENT, `select public.meeting_post_message('${id}', 'hello from the mentor')`); });
  it("members see the meeting, its members and its chat; nobody else does, administrators included", async () => {
    for (const u of [MENT, CAND]) {
      expect(await count(u, `select 1 from public.meetings where meeting_id='${id}'`), "meeting").toBe(1);
      expect(await count(u, `select 1 from public.meeting_members where meeting_id='${id}'`), "members").toBe(2);
      expect(await count(u, `select 1 from public.meeting_messages where meeting_id='${id}'`), "chat").toBe(1);
    }
    for (const u of [A1, MENT2, EMP1, STRANGER]) for (const t of ["meetings", "meeting_members", "meeting_messages"])
      expect(await count(u, `select 1 from public.${t} where meeting_id='${id}'`), `${u} ${t}`).toBe(0);
    expect(await count(null, `select 1 from public.meetings`, "anon")).toBe(-1);
  });
  it("nobody writes the tables directly", async () => {
    for (const u of [MENT, A1]) {
      expect((await as(u, `insert into public.meetings(kind,title,host_id) values ('board','x','${u}')`)).msg).toMatch(/permission denied/);
      expect((await as(u, `update public.meetings set title='x'`)).msg).toMatch(/permission denied/);
      expect((await as(u, `delete from public.meeting_members`)).msg).toMatch(/permission denied/);
      expect((await as(u, `insert into public.meeting_messages(meeting_id,sender_id,body) values ('${id}','${u}','x')`)).msg).toMatch(/permission denied/);
      expect((await as(u, `insert into public.meeting_members(meeting_id,user_id,member_role) values ('${id}','${u}','guest')`)).msg).toMatch(/permission denied/);
    }
  });
});

describe("chat", () => {
  let id: string;
  beforeAll(async () => { id = await mk(A1, "board", [A2]); });
  it("a member posts as themselves", async () => {
    const mid = (await as(A2, `select public.meeting_post_message('${id}', 'my words') r`)).r;
    expect((await c.query(`select sender_id, body from public.meeting_messages where message_id = ${mid}`)).rows[0]).toEqual({ sender_id: A2, body: "my words" });
  });
  it("a non-member cannot post, and an empty or oversize message is refused", async () => {
    expect((await as(EMP1, `select public.meeting_post_message('${id}', 'let me in')`)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await as(A1, `select public.meeting_post_message('${id}', '   ')`)).msg).toMatch(/check constraint|violates/);
    expect((await as(A1, `select public.meeting_post_message('${id}', '${"x".repeat(2001)}')`)).msg).toMatch(/check constraint|violates/);
  });
});

describe("ending and deleting", () => {
  it("only the host ends it, and then nobody can join or chat; the host deletes it only after it has ended", async () => {
    const id = await mk(A1, "board", [A2]);
    expect((await as(A2, `select public.meeting_end('${id}')`)).msg).toContain("MEETING_HOST_ONLY");
    expect((await as(EMP1, `select public.meeting_end('${id}')`)).msg).toContain("MEETING_HOST_ONLY");
    expect((await as(A2, `select public.meeting_can_join('${id}') r`)).r).toBe(true);
    expect((await as(A1, `select public.meeting_delete('${id}')`)).msg).toContain("MEETING_END_IT_FIRST");
    expect((await as(A1, `select public.meeting_end('${id}')`)).msg).toBe("ok");
    expect((await as(A2, `select public.meeting_can_join('${id}') r`)).r).toBe(false);
    expect((await as(A1, `select public.meeting_can_join('${id}') r`)).r).toBe(false);
    expect((await as(A2, `select public.meeting_post_message('${id}', 'late')`)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect(await count(A2, `select 1 from public.meetings where meeting_id='${id}'`)).toBe(1);   // a member still sees what was kept
    expect((await as(A2, `select public.meeting_delete('${id}')`)).msg).toContain("MEETING_HOST_ONLY");
    expect((await as(A1, `select public.meeting_delete('${id}')`)).msg).toBe("ok");
    expect(Number((await c.query(`select count(*)::int n from public.meetings where meeting_id='${id}'`)).rows[0].n)).toBe(0);
    expect(Number((await c.query(`select count(*)::int n from public.meeting_members where meeting_id='${id}'`)).rows[0].n)).toBe(0);
  });
});

describe("what is sent through realtime", () => {
  it("the chat, the meeting's status, admissions, hands and mutes, and not the member list", async () => {
    await c.query(`do $$ begin if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then create publication supabase_realtime; end if; end $$`);
    for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
    const t = (await c.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' and tablename like 'meeting%' order by 1`)).rows.map((r) => r.tablename);
    expect(t).toEqual(expect.arrayContaining(["meeting_admissions", "meeting_captions", "meeting_hands", "meeting_messages", "meeting_mutes", "meeting_notes", "meeting_recording_consent", "meeting_recordings", "meeting_transcript_consent", "meetings"]));
    expect(t).not.toContain("meeting_members"); expect(t).not.toContain("meeting_guest_links"); expect(t).not.toContain("meeting_attendance");          // the member list, the guest link and the attendance record are not announced
  });
});

describe("the realtime channel", () => {
  let id: string;
  beforeAll(async () => { id = await mk(MENT, "mentor_candidate", [CAND]); });
  const send = (u: string, topic: string) => onTopic(u, topic, `insert into realtime.messages(topic, extension, payload, event, private) values ('${topic}', 'broadcast', '{}'::jsonb, 'signal', true)`);
  const hear = async (u: string, topic: string) => { const r = await onTopic(u, topic, `select count(*)::int r from realtime.messages where topic = '${topic}'`); return r.msg === "ok" ? r.r : -1; };
  it("a member of an open meeting may send and hear on its channel", async () => {
    for (const u of [MENT, CAND]) expect((await send(u, `meeting:${id}`)).msg, u).toBe("ok");
    expect(await hear(CAND, `meeting:${id}`)).toBeGreaterThan(0);
  });
  it("nobody else may: not an administrator, not another mentor, not an employer", async () => {
    for (const u of [A1, MENT2, EMP1, STRANGER]) {
      expect((await send(u, `meeting:${id}`)).msg, `send ${u}`).toMatch(/row-level security/);
      expect(await hear(u, `meeting:${id}`), `hear ${u}`).toBe(0);
    }
  });
  it("a made-up or malformed channel name gets nobody in", async () => {
    for (const t of ["meeting:not-a-uuid", `meeting:${id}x`, `${id}`, `meeting:${id.replace(/./, "z")}`, "meeting:00000000-0000-0000-0000-000000000000", `Meeting:${id}`, `meeting:${id}; drop table x`])
      expect((await send(MENT, t)).msg, t).toMatch(/row-level security|invalid/);
  });
  it("closes when the meeting ends", async () => {
    const id2 = await mk(MENT, "mentor_candidate", [CAND]);
    expect((await send(CAND, `meeting:${id2}`)).msg).toBe("ok");
    await as(MENT, `select public.meeting_end('${id2}')`);
    expect((await send(CAND, `meeting:${id2}`)).msg).toMatch(/row-level security/);
    expect((await send(MENT, `meeting:${id2}`)).msg).toMatch(/row-level security/);
  });
});

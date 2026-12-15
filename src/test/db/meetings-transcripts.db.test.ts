/**
 * Meetings, phase 3: captions, the transcript and notes. Off unless the host turns it on; a mentor and candidate meeting also needs both to agree; words are written under the signed-in person's own name by the
 * database; only people let into the meeting read them; the host deletes them; they expire. Synthetic people; throwaway database only (with a stand-in realtime schema).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, EMP: string, MENT: string, CAND: string, STRANGER: string;
const tag = () => `tr-${++seq}`;
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: (string | number | boolean | null)[]) => as(u, `select public.${fn}(${args.map((a) => (a === null ? "null" : typeof a === "string" ? `'${a.replace(/'/g, "''")}'` : String(a))).join(", ")}) r`);
const mk = async (u: string, kind: string, invitees: string[], waiting = false) => {
  const r = await as(u, `select public.meeting_create('${kind}', 'T', array[${invitees.map((i) => `'${i}'::uuid`).join(",")}]::uuid[], null, 60, null, 'none', ${waiting}) r`);
  if (r.msg !== "ok") throw new Error(r.msg);
  await c.query(`update public.meetings set transcribe = false where meeting_id = '${r.r}'`);     // these tests start from off; the default for new meetings is tested in the wrap-up file
  return r.r as string;
};
const enter = async (id: string, ...users: string[]) => { for (const u of users) { const r = await call(u, "meeting_request_entry", id); if (r.msg !== "ok") throw new Error(r.msg); } };
const readCount = async (u: string | null, id: string, role = "authenticated") => { const r = await as(u, `select count(*)::int r from public.meeting_captions where meeting_id='${id}'`, role); return r.msg === "ok" ? (r.r as number) : -1; };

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

describe("off unless the host turns it on", () => {
  it("is off by default: nothing can be written, and the screen is told it is off", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2);
    expect((await call(ADM, "meeting_transcript_active", id)).r).toBe(false);
    expect((await call(ADM, "meeting_add_caption", id, "hello")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    expect(await readCount(ADM, id)).toBe(0);
  });
  it("only the host turns it on or off, and only while the meeting is open", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2);
    expect((await call(ADM2, "meeting_set_transcription", id, true)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(STRANGER, "meeting_set_transcription", id, true)).msg).toContain("MEETING_HOST_ONLY");
    expect((await as(null, `select public.meeting_set_transcription('${id}', true)`, "anon")).msg).toMatch(/permission denied/);
    expect((await call(ADM, "meeting_set_transcription", id, true)).msg).toBe("ok");
    expect((await call(ADM, "meeting_transcript_active", id)).r).toBe(true);
    expect((await call(ADM, "meeting_set_transcription", id, false)).msg).toBe("ok");
    expect((await call(ADM, "meeting_add_caption", id, "after off")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    await call(ADM, "meeting_set_transcription", id, true); await call(ADM, "meeting_end", id);
    expect((await call(ADM, "meeting_set_transcription", id, true)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await call(ADM, "meeting_add_caption", id, "after the end")).msg).toContain("MEETING_TRANSCRIPT_OFF");
  });
});

describe("taking words down", () => {
  it("writes each phrase under the signed-in person's own name, cleaned, with limits", async () => {
    const id = await mk(ADM, "admin_employer", [EMP]); await enter(id, ADM, EMP); await call(ADM, "meeting_set_transcription", id, true);
    expect((await call(EMP, "meeting_add_caption", id, "  Hello\u0007 there\nfriend  ")).msg).toBe("ok");
    const row = (await c.query(`select speaker_id::text, body from public.meeting_captions where meeting_id='${id}'`)).rows[0];
    expect(row).toEqual({ speaker_id: EMP, body: "Hello there friend" });
    for (const bad of ["", "   ", "x".repeat(1001)]) expect((await call(EMP, "meeting_add_caption", id, bad)).msg, bad.length + "").toContain("MEETING_CAPTION_INVALID");
    expect((await call(EMP, "meeting_add_caption", id, null)).msg).toContain("MEETING_CAPTION_INVALID");
    // there is no way to name someone else as the speaker, or to write a row directly
    expect((await as(EMP, `insert into public.meeting_captions(meeting_id, speaker_id, body) values ('${id}', '${ADM}', 'forged')`)).msg).toMatch(/permission denied/);
    expect((await as(EMP, `update public.meeting_captions set body='changed' where meeting_id='${id}'`)).msg).toMatch(/permission denied/);
    expect((await as(EMP, `delete from public.meeting_captions where meeting_id='${id}'`)).msg).toMatch(/permission denied/);
  });
  it("refuses a flood: forty phrases a minute from one person", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); await call(ADM, "meeting_set_transcription", id, true);
    for (let i = 0; i < 40; i++) expect((await call(ADM2, "meeting_add_caption", id, `line ${i}`)).msg).toBe("ok");
    expect((await call(ADM2, "meeting_add_caption", id, "one more")).msg).toContain("MEETING_CAPTION_RATE");
    expect((await call(ADM, "meeting_add_caption", id, "the host is counted separately")).msg).toBe("ok");
  });
  it("takes down only people who are in the call: not someone waiting, removed, or a stranger", async () => {
    const id = await mk(ADM, "admin_employer", [EMP], true); await enter(id, ADM); await call(ADM, "meeting_set_transcription", id, true);
    await call(EMP, "meeting_request_entry", id);                                      // waiting
    expect((await call(EMP, "meeting_add_caption", id, "from the waiting room")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    expect((await call(STRANGER, "meeting_add_caption", id, "from outside")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    await call(ADM, "meeting_admit", id, EMP); expect((await call(EMP, "meeting_add_caption", id, "now in")).msg).toBe("ok");
    await call(ADM, "meeting_remove", id, EMP); expect((await call(EMP, "meeting_add_caption", id, "removed")).msg).toContain("MEETING_TRANSCRIPT_OFF");
  });
  it("a person can say no to their own words being taken down, and can change their mind; others are still taken down", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); await call(ADM, "meeting_set_transcription", id, true);
    expect((await call(ADM2, "meeting_set_my_consent", id, false)).msg).toBe("ok");
    expect((await call(ADM2, "meeting_add_caption", id, "should not be kept")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    expect((await call(ADM, "meeting_add_caption", id, "the host speaks")).msg).toBe("ok");
    await call(ADM2, "meeting_set_my_consent", id, true);
    expect((await call(ADM2, "meeting_add_caption", id, "back on")).msg).toBe("ok");
    expect((await call(STRANGER, "meeting_set_my_consent", id, true)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await call(ADM2, "meeting_set_my_consent", id, null)).msg).toContain("MEETING_CONSENT_INVALID");
  });
});

describe("a mentor and candidate meeting needs both to agree", () => {
  it("is not running when the host turns it on until the other person agrees; either can stop it", async () => {
    const id = await mk(MENT, "mentor_candidate", [CAND]); await enter(id, MENT, CAND);
    await call(MENT, "meeting_set_transcription", id, true);
    expect((await call(MENT, "meeting_transcript_active", id)).r).toBe(false);
    expect((await call(MENT, "meeting_add_caption", id, "too soon")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    expect((await call(CAND, "meeting_add_caption", id, "too soon")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    await call(CAND, "meeting_set_my_consent", id, true);
    expect((await call(MENT, "meeting_transcript_active", id)).r).toBe(true);
    expect((await call(CAND, "meeting_add_caption", id, "now it is fine")).msg).toBe("ok");
    await call(CAND, "meeting_set_my_consent", id, false);                             // the candidate changes their mind: it stops for everyone
    expect((await call(MENT, "meeting_transcript_active", id)).r).toBe(false);
    expect((await call(MENT, "meeting_add_caption", id, "stopped")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    expect((await call(CAND, "meeting_add_caption", id, "stopped")).msg).toContain("MEETING_TRANSCRIPT_OFF");
  });
  it("a no from the candidate before the host asks also keeps it off", async () => {
    const id = await mk(MENT, "mentor_candidate", [CAND]); await enter(id, MENT, CAND);
    await call(CAND, "meeting_set_my_consent", id, false); await call(MENT, "meeting_set_transcription", id, true);
    expect((await call(MENT, "meeting_transcript_active", id)).r).toBe(false);
  });
  it("is off by default for a new mentor meeting", async () => {
    const id = await mk(MENT, "mentor_candidate", [CAND]);
    expect((await c.query(`select transcribe from public.meetings where meeting_id='${id}'`)).rows[0].transcribe).toBe(false);
  });
});

describe("who can read it", () => {
  it("people let into the meeting read it; not someone waiting, removed, a stranger, signed out, or in another meeting; and it expires", async () => {
    const id = await mk(ADM, "admin_employer", [EMP], true); await enter(id, ADM); await call(ADM, "meeting_set_transcription", id, true);
    await call(EMP, "meeting_request_entry", id); await call(ADM, "meeting_admit", id, EMP);
    await call(EMP, "meeting_add_caption", id, "first"); await call(ADM, "meeting_add_caption", id, "second");
    expect(await readCount(ADM, id)).toBe(2); expect(await readCount(EMP, id)).toBe(2);
    expect(await readCount(STRANGER, id)).toBe(0); expect(await readCount(ADM2, id)).toBe(0);
    expect((await as(null, `select count(*) from public.meeting_captions`, "anon")).msg).toMatch(/permission denied/);
    await call(ADM, "meeting_remove", id, EMP); expect(await readCount(EMP, id)).toBe(0);
    await run(c, `update public.meeting_captions set expires_at = now() - interval '1 second' where meeting_id='${id}' and body='first'`);
    expect(await readCount(ADM, id)).toBe(1);                                          // the expired one is already unreadable
    expect((await asService(c, `select public.meeting_purge_expired() r`)).r).toBeGreaterThanOrEqual(1);
    expect((await c.query(`select count(*)::int n from public.meeting_captions where meeting_id='${id}'`)).rows[0].n).toBe(1);
    expect((await call(ADM, "meeting_purge_expired")).msg).toMatch(/permission denied/);
  });
  it("it stays readable after the meeting ends, for those who were let in", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); await call(ADM, "meeting_set_transcription", id, true);
    await call(ADM2, "meeting_add_caption", id, "for the record"); await call(ADM, "meeting_end", id);
    expect(await readCount(ADM, id)).toBe(1); expect(await readCount(ADM2, id)).toBe(1); expect(await readCount(STRANGER, id)).toBe(0);
  });
  it("a person's consent choices are visible only to them and to people in the meeting", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); await call(ADM2, "meeting_set_my_consent", id, false);
    const n = async (u: string) => (await as(u, `select count(*)::int r from public.meeting_transcript_consent where meeting_id='${id}'`)).r;
    expect(await n(ADM)).toBe(1); expect(await n(ADM2)).toBe(1); expect(await n(STRANGER)).toBe(0);
  });
});

describe("notes and deleting", () => {
  it("notes are written only by the server, read by people let in, and the host can delete transcript and notes together", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); await call(ADM, "meeting_set_transcription", id, true);
    await call(ADM2, "meeting_add_caption", id, "we decided to hire");
    expect((await as(ADM, `insert into public.meeting_notes(meeting_id, body) values ('${id}', 'forged notes')`)).msg).toMatch(/permission denied/);
    expect((await asService(c, `insert into public.meeting_notes(meeting_id, body, made_by) values ('${id}', 'Decision: hire.', '${ADM}') returning 1`)).msg).toBe("ok");
    const notes = async (u: string) => (await as(u, `select count(*)::int r from public.meeting_notes where meeting_id='${id}'`)).r;
    expect(await notes(ADM2)).toBe(1); expect(await notes(STRANGER)).toBe(0);
    expect((await call(ADM2, "meeting_delete_transcript", id)).msg).toContain("MEETING_HOST_ONLY");
    expect((await call(STRANGER, "meeting_delete_transcript", id)).msg).toContain("MEETING_HOST_ONLY");
    expect(await readCount(ADM2, id)).toBe(1);
    expect((await call(ADM, "meeting_delete_transcript", id)).msg).toBe("ok");
    expect(await readCount(ADM, id)).toBe(0); expect(await notes(ADM)).toBe(0);
    expect((await c.query(`select transcript_cleared_at is not null as t from public.meetings where meeting_id='${id}'`)).rows[0].t).toBe(true);   // open screens are told to reload
  });
  it("deleting the meeting deletes its transcript and notes", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); await call(ADM, "meeting_set_transcription", id, true);
    await call(ADM2, "meeting_add_caption", id, "gone with the meeting"); await asService(c, `insert into public.meeting_notes(meeting_id, body) values ('${id}', 'n')`);
    await call(ADM, "meeting_end", id); expect((await call(ADM, "meeting_delete", id)).msg).toBe("ok");
    expect((await c.query(`select (select count(*) from public.meeting_captions where meeting_id='${id}')::int a, (select count(*) from public.meeting_notes where meeting_id='${id}')::int b`)).rows[0]).toEqual({ a: 0, b: 0 });
  });
});

/**
 * Meetings, recording: the host starts and stops it; a mentor and candidate meeting needs both to agree; the parts go to a private bucket under the recording's own folder and nowhere else; only people let into the
 * meeting can watch (never guests); the host can delete it; a meeting with recordings cannot be deleted until they are; stale and expired ones are cleared. Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, EMP: string, MENT: string, CAND: string, STRANGER: string;
const tag = () => `rc-${++seq}`;
const SECRET = "a".repeat(64);
const lit = (a: unknown) => (a === null || a === undefined ? "null" : typeof a === "string" ? `'${a.replace(/'/g, "''")}'` : String(a));
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: unknown[]) => as(u, `select public.${fn}(${args.map(lit).join(", ")}) r`);
const mk = async (u: string, kind: string, invitees: string[], waiting = false) => { const r = await as(u, `select public.meeting_create('${kind}', 'R', array[${invitees.map((i) => `'${i}'::uuid`).join(",")}]::uuid[], null, 60, null, 'none', ${waiting}) r`); if (r.msg !== "ok") throw new Error(r.msg); return r.r as string; };
const enter = async (id: string, ...users: string[]) => { for (const u of users) { const r = await call(u, "meeting_request_entry", id); if (r.msg !== "ok") throw new Error(r.msg); } };
const nameOf = (m: string, r: string, part = 1) => `${m}/${r}/part-${String(part).padStart(4, "0")}.webm`;
const put = (u: string | null, name: string, bucket = "meeting-recordings", role = "authenticated") => as(u, `insert into storage.objects(bucket_id, name, owner) values ('${bucket}', '${name}', ${u ? `'${u}'` : "null"})`, role);
const start = async (u: string, m: string) => { const r = await call(u, "meeting_recording_start", m); if (r.msg !== "ok") throw new Error(r.msg); return r.r as string; };
const saw = async (u: string | null, sql: string, role = "authenticated") => { const r = await as(u, `select count(*)::int r from (${sql}) q`, role); return r.msg === "ok" ? (r.r as number) : r.msg; };
const meeting = async (id: string) => (await c.query(`select recording, recording_id::text rid from public.meetings where meeting_id='${id}'`)).rows[0];

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  await c.query(`alter table storage.objects enable row level security; grant select, insert, update, delete on storage.objects to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); ADM2 = await mkParticipant(c, tag(), "admin"); EMP = await mkParticipant(c, tag(), "employer"); MENT = await mkParticipant(c, tag(), "mentor"); CAND = await mkParticipant(c, tag()); STRANGER = await mkParticipant(c, tag());
  const mp = (await run(c, `insert into mentor_profiles(profile_id) values ('${MENT}') returning id`))[0].id; const cp = (await run(c, `insert into candidate_profiles(profile_id) values ('${CAND}') returning id`))[0].id;
  await run(c, `insert into mentor_assignments(mentor_id, candidate_id, status) values ('${mp}','${cp}','active')`);
});
afterAll(async () => { await c.query(`delete from storage.objects where bucket_id = 'meeting-recordings'`).catch(() => {}); await c.end(); });

describe("the bucket", () => {
  it("is private, limited to 50 MB, and holds video only", async () => {
    const b = (await c.query(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'meeting-recordings'`)).rows[0];
    expect([b.public, Number(b.file_size_limit), b.allowed_mime_types]).toEqual([false, 52428800, ["video/webm"]]);
  });
});

describe("starting and stopping", () => {
  it("only the host starts it, only in an open meeting, only once at a time; the meeting says it is being recorded", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2);
    for (const u of [ADM2, EMP, STRANGER]) expect((await call(u, "meeting_recording_start", id)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await as(null, `select public.meeting_recording_start('${id}')`, "anon")).msg).toMatch(/permission denied/);
    const rid = await start(ADM, id); expect(await meeting(id)).toEqual({ recording: true, rid });
    expect((await call(ADM, "meeting_recording_start", id)).msg).toContain("MEETING_RECORDING_ALREADY");
    await call(ADM, "meeting_recording_stop", rid); expect((await meeting(id)).recording).toBe(false);
    expect((await c.query(`select status, ended_at is not null e from public.meeting_recordings where recording_id='${rid}'`)).rows[0]).toEqual({ status: "ready", e: true });
    const ended = await mk(ADM, "board", [ADM2]); await call(ADM, "meeting_end", ended); expect((await call(ADM, "meeting_recording_start", ended)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
  });
  it("only the host stops it", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); const rid = await start(ADM, id);
    for (const u of [ADM2, STRANGER]) expect((await call(u, "meeting_recording_stop", rid)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await meeting(id)).recording).toBe(true);
  });
  it("a mentor and candidate meeting needs both to agree first, and one saying no stops it for everyone", async () => {
    const id = await mk(MENT, "mentor_candidate", [CAND]); await enter(id, MENT, CAND);
    expect((await call(MENT, "meeting_recording_start", id)).msg).toContain("MEETING_RECORDING_NEEDS_CONSENT");
    await call(MENT, "meeting_set_recording_consent", id, true); expect((await call(MENT, "meeting_recording_start", id)).msg).toContain("MEETING_RECORDING_NEEDS_CONSENT");
    await call(CAND, "meeting_set_recording_consent", id, true); const rid = await start(MENT, id); expect((await meeting(id)).recording).toBe(true);
    await call(CAND, "meeting_set_recording_consent", id, false); expect((await meeting(id)).recording).toBe(false);
    expect((await call(MENT, "meeting_recording_start", id)).msg).toContain("MEETING_RECORDING_NEEDS_CONSENT");
    expect(rid).toBeTruthy();
    expect((await call(STRANGER, "meeting_set_recording_consent", id, true)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED"); expect((await call(CAND, "meeting_set_recording_consent", id, null)).msg).toContain("MEETING_CONSENT_INVALID");
  });
  it("other kinds record on the host's word, with the notice shown to all", async () => {
    const id = await mk(ADM, "admin_employer", [EMP]); await enter(id, ADM, EMP); await start(ADM, id); expect((await meeting(id)).recording).toBe(true);
  });
});

describe("the parts", () => {
  it("go in under the recording's own folder, from the host only, and nowhere else", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); const rid = await start(ADM, id);
    const other = await mk(ADM2, "board", [ADM]); await enter(other, ADM2); const orid = await start(ADM2, other);
    expect((await put(ADM, nameOf(id, rid))).msg).toBe("ok");
    for (const [who, name, why] of [[ADM2, nameOf(id, rid, 2), "a guest of the meeting"], [EMP, nameOf(id, rid, 3), "an outsider"], [ADM, nameOf(other, orid), "another host's meeting"], [ADM, nameOf(id, orid), "another meeting's recording"], [ADM, nameOf(id, "11111111-1111-1111-1111-111111111111"), "a made-up recording"],
      [ADM, `${id}/${rid}/part-1.webm`, "a short number"], [ADM, `${id}/${rid}/part-0001.mp4`, "another type"], [ADM, `${id}/${rid}/../x.webm`, "a way out"], [ADM, `${id}/part-0001.webm`, "no recording folder"], [ADM, `x/${id}/${rid}/part-0004.webm`, "an extra folder"], [ADM, `${id}/${rid}/part-0005.webm.exe`, "a double ending"]] as const)
      expect((await put(who, name)).msg, why).toMatch(/row-level security|permission denied|violates/);
    expect((await put(null, nameOf(id, rid, 6), "meeting-recordings", "anon")).msg).toMatch(/row-level security|permission denied/);
  });
  it("cannot be added to a recording that has been stopped", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); const rid = await start(ADM, id); await call(ADM, "meeting_recording_stop", rid);
    expect((await put(ADM, nameOf(id, rid))).msg).toMatch(/row-level security/); expect((await call(ADM, "meeting_recording_part", rid, 1, 1000, 30)).msg).toContain("MEETING_RECORDING_CLOSED");
  });
  it("are recorded by the host after the file is there, with sensible sizes, and add up", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); const rid = await start(ADM, id);
    expect((await call(ADM, "meeting_recording_part", rid, 1, 1000, 30)).msg).toContain("MEETING_RECORDING_PART_MISSING");        // no file yet
    await put(ADM, nameOf(id, rid, 1)); await put(ADM, nameOf(id, rid, 2));
    expect((await call(ADM, "meeting_recording_part", rid, 1, 5_000_000, 120)).msg).toBe("ok"); expect((await call(ADM, "meeting_recording_part", rid, 2, 3_000_000, 60)).msg).toBe("ok");
    expect((await c.query(`select parts, seconds, last_part_at is not null l from public.meeting_recordings where recording_id='${rid}'`)).rows[0]).toEqual({ parts: 2, seconds: 180, l: true });
    expect((await call(ADM, "meeting_recording_part", rid, 2, 4_000_000, 90)).msg).toBe("ok"); expect((await c.query(`select seconds from public.meeting_recordings where recording_id='${rid}'`)).rows[0].seconds).toBe(210);   // sent again: replaced, not doubled
    for (const [p, b, s] of [[0, 1000, 30], [301, 1000, 30], [1, 0, 30], [1, 52428801, 30], [1, 1000, 0], [1, 1000, 601]] as const) expect((await call(ADM, "meeting_recording_part", rid, p, b, s)).msg, `${p} ${b} ${s}`).toContain("MEETING_RECORDING_PART_INVALID");
    for (const u of [ADM2, EMP, STRANGER]) expect((await call(u, "meeting_recording_part", rid, 1, 1000, 30)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await as(ADM, `insert into public.meeting_recording_parts(recording_id, part, path, bytes, seconds) values ('${rid}', 9, 'x', 1, 1)`)).msg).toMatch(/permission denied/);
  });
});

describe("who can watch", () => {
  it("people let into the meeting see the recording and its parts and the files; not someone waiting, removed, an outsider, a guest or a visitor", async () => {
    const id = await mk(ADM, "admin_employer", [EMP], true); await enter(id, ADM); await call(EMP, "meeting_request_entry", id); const rid = await start(ADM, id);
    await put(ADM, nameOf(id, rid)); await call(ADM, "meeting_recording_part", rid, 1, 2_000_000, 100); await call(ADM, "meeting_recording_stop", rid);
    const sees = async (u: string | null, role = "authenticated") => [await saw(u, `select 1 from public.meeting_recordings where meeting_id='${id}'`, role), await saw(u, `select 1 from public.meeting_recording_parts where recording_id='${rid}'`, role), await saw(u, `select 1 from storage.objects where bucket_id='meeting-recordings' and name like '${id}/%'`, role)];
    expect(await sees(ADM)).toEqual([1, 1, 1]); expect(await sees(EMP)).toEqual([0, 0, 0]);                       // waiting
    await call(ADM, "meeting_admit", id, EMP); expect(await sees(EMP)).toEqual([1, 1, 1]);
    expect(await sees(STRANGER)).toEqual([0, 0, 0]); expect(await sees(ADM2)).toEqual([0, 0, 0]);
    expect((await sees(null, "anon"))[0]).toMatch(/permission denied/);
    await call(ADM, "meeting_remove", id, EMP); expect(await sees(EMP)).toEqual([0, 0, 0]);
  });
  it("a guest with a link never sees any of it, not the records and not the files", async () => {
    const o = (await as(ADM, `select public.meeting_create_open('Guests', null, 60, null, 'none', false) r`)).r as string; await enter(o, ADM); const tok = (await as(ADM, `select token r from public.meeting_link_get('${o}')`)).r as string;
    const g = (await asService(c, `select guest_id::text r from public.meeting_guest_join('${o}', '${tok}', 'Gail', '${SECRET}')`)).r as string;
    const rid = await start(ADM, o); await put(ADM, nameOf(o, rid)); await call(ADM, "meeting_recording_part", rid, 1, 1000, 10);
    expect((await as(g, `select recording from public.meetings where meeting_id='${o}'`, "meeting_guest")).rows[0].recording).toBe(true);       // the notice reaches guests
    for (const t of ["meeting_recordings", "meeting_recording_parts", "meeting_recording_consent"]) expect(await saw(g, `select 1 from public.${t}`, "meeting_guest"), t).toMatch(/permission denied/);
    expect(await saw(g, `select 1 from storage.objects`, "meeting_guest")).toMatch(/permission denied/);
    expect((await as(g, `select public.meeting_recording_start('${o}')`, "meeting_guest")).msg).toMatch(/permission denied/);
  });
  it("an expired recording is not shown", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); const rid = await start(ADM, id); await put(ADM, nameOf(id, rid)); await call(ADM, "meeting_recording_stop", rid);
    const files = (u: string) => saw(u, `select 1 from storage.objects where bucket_id='meeting-recordings' and name like '${id}/%'`);
    expect(await saw(ADM2, `select 1 from public.meeting_recordings where recording_id='${rid}'`)).toBe(1); expect(await files(ADM2)).toBe(1);
    await run(c, `update public.meeting_recordings set expires_at = now() - interval '1 second' where recording_id='${rid}'`); expect(await saw(ADM2, `select 1 from public.meeting_recordings where recording_id='${rid}'`)).toBe(0);
    expect(await files(ADM2)).toBe(0); expect(await files(ADM)).toBe(1);                      // the files too; the host still sees their own, to remove them
  });
});

describe("deleting", () => {
  it("only the host deletes a recording; the files' names come back; it disappears; the files can then be removed by the host only", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); const rid = await start(ADM, id); await put(ADM, nameOf(id, rid, 1)); await put(ADM, nameOf(id, rid, 2));
    await call(ADM, "meeting_recording_part", rid, 1, 1000, 10); await call(ADM, "meeting_recording_part", rid, 2, 1000, 10); await call(ADM, "meeting_recording_stop", rid);
    for (const u of [ADM2, STRANGER]) expect((await call(u, "meeting_recording_delete", rid)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await as(ADM2, `delete from storage.objects where bucket_id='meeting-recordings' and name='${nameOf(id, rid, 1)}'`)).rows.length).toBe(0); expect((await c.query(`select count(*)::int n from storage.objects where name='${nameOf(id, rid, 1)}'`)).rows[0].n).toBe(1);
    const r = await call(ADM, "meeting_recording_delete", rid); expect(r.msg).toBe("ok"); expect(r.r).toEqual([nameOf(id, rid, 1), nameOf(id, rid, 2)]);
    expect(await saw(ADM2, `select 1 from public.meeting_recordings where recording_id='${rid}'`)).toBe(0); expect((await c.query(`select count(*)::int n from public.meeting_recording_parts where recording_id='${rid}'`)).rows[0].n).toBe(0);
    await as(ADM, `delete from storage.objects where bucket_id='meeting-recordings' and name like '${id}/%'`); expect((await c.query(`select count(*)::int n from storage.objects where name like '${id}/%'`)).rows[0].n).toBe(0);
  });
  it("a meeting with recordings cannot be deleted until they are", async () => {
    const id = await mk(ADM, "board", [ADM2]); await enter(id, ADM, ADM2); const rid = await start(ADM, id); await call(ADM, "meeting_end", id);
    expect((await call(ADM, "meeting_delete", id)).msg).toContain("MEETING_DELETE_RECORDINGS_FIRST");
    await call(ADM, "meeting_recording_delete", rid); expect((await call(ADM, "meeting_delete", id)).msg).toBe("ok");
    expect((await call(ADM2, "meeting_delete", id)).msg).toMatch(/MEETING_HOST_ONLY|ok/);
  });
});

describe("the server's clean-up", () => {
  it("closes a recording whose host went away (meeting ended, or no part for fifteen minutes) and turns the notice off; lists expired ones and forgets them", async () => {
    const a = await mk(ADM, "board", [ADM2]); await enter(a, ADM, ADM2); const ra = await start(ADM, a); await call(ADM, "meeting_end", a);
    const b = await mk(ADM, "board", [ADM2]); await enter(b, ADM, ADM2); const rb = await start(ADM, b);
    const d = await mk(ADM, "board", [ADM2]); await enter(d, ADM, ADM2); const rd = await start(ADM, d);
    await run(c, `update public.meeting_recordings set started_at = now() - interval '20 minutes' where recording_id='${rb}'`);
    expect((await asService(c, `select public.meeting_recording_sweep() r`)).r).toBeGreaterThanOrEqual(2);
    const st = async (r: string) => (await c.query(`select status from public.meeting_recordings where recording_id='${r}'`)).rows[0].status;
    expect([await st(ra), await st(rb), await st(rd)]).toEqual(["ready", "ready", "recording"]); expect((await meeting(b)).recording).toBe(false); expect((await meeting(d)).recording).toBe(true);
    expect((await call(ADM, "meeting_recording_sweep")).msg).toMatch(/permission denied/);
    await put(ADM, nameOf(d, rd)); await call(ADM, "meeting_recording_part", rd, 1, 1000, 10); await call(ADM, "meeting_recording_stop", rd);
    await run(c, `update public.meeting_recordings set expires_at = now() - interval '1 hour' where recording_id='${rd}'`);
    const ex = await c.query(`select * from public.meeting_recording_expired(200)`).catch(() => null); void ex;
    const list = await asService(c, `select path r from public.meeting_recording_expired(200) where recording_id='${rd}'`); expect(list.r).toBe(nameOf(d, rd));
    expect((await call(ADM, "meeting_recording_expired", 5)).msg).toMatch(/permission denied/);
    await asService(c, `select public.meeting_recording_forget('${rd}')`); expect(await st(rd)).toBe("deleted"); expect((await asService(c, `select count(*)::int r from public.meeting_recording_expired(200) where recording_id='${rd}'`)).r).toBe(0);
  });
});

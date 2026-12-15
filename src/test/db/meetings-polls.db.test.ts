/**
 * Meetings: quick polls. The host launches a poll (question, 2 to 8 options, one choice or several, named or anonymous); everyone let into the meeting, accounts and guests, votes and may change the vote until it is
 * closed; counts are readable by them; who chose what is readable by no one, except the host for a named poll. Ended meetings, closed polls, people not let in and people sent away accept no votes.
 * Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, EMP: string, STRANGER: string;
const SECRET = "c".repeat(64);
const tag = () => `pl-${++seq}`;
const lit = (a: unknown): string => (a === null || a === undefined ? "null" : Array.isArray(a) ? `array[${a.map(lit).join(",")}]${a.length && typeof a[0] === "string" ? "::text[]" : a.length ? "::integer[]" : "::integer[]"}` : typeof a === "string" ? `'${a.replace(/'/g, "''")}'` : String(a));
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: unknown[]) => as(u, `select public.${fn}(${args.map(lit).join(", ")}) r`);
const guestCall = (g: string, fn: string, ...args: unknown[]) => as(g, `select public.${fn}(${args.map(lit).join(", ")}) r`, "meeting_guest");
/** a board meeting: ADM hosts, ADM2 and EMP-less invited; everyone who is invited is let in at once */
const board = async () => { const r = await as(ADM, `select public.meeting_create('board', 'Poll meeting', array['${ADM2}'::uuid]::uuid[], null, 60, null, 'none', false) r`); if (r.msg !== "ok") throw new Error(r.msg); await call(ADM, "meeting_request_entry", r.r); await call(ADM2, "meeting_request_entry", r.r); return r.r as string; };
const openMeeting = async (waiting = true) => { const r = await as(ADM, `select public.meeting_create_open('Poll guests', null, 60, null, 'none', ${waiting}) r`); if (r.msg !== "ok") throw new Error(r.msg); await call(ADM, "meeting_request_entry", r.r); return r.r as string; };
const guestIn = async (id: string, name = "Guest Gail", admit = true) => {
  const tok = (await as(ADM, `select token r from public.meeting_link_get('${id}')`)).r as string;
  const g = (await asService(c, `select guest_id::text r from public.meeting_guest_join('${id}', ${lit(tok)}, ${lit(name)}, ${lit(SECRET)})`)).r as string;
  if (admit) await call(ADM, "meeting_admit", id, g); return g;
};
const OPTS = ["Yes", "No", "Not sure"];
const start = async (id: string, opts: { q?: string; options?: string[]; multiple?: boolean; anonymous?: boolean | null } = {}) => {
  const r = await call(ADM, "meeting_poll_start", id, opts.q ?? "Shall we go ahead?", opts.options ?? OPTS, opts.multiple ?? false, opts.anonymous === undefined ? null : opts.anonymous); if (r.msg !== "ok") throw new Error(r.msg); return r.r as string;
};
const poll = async (pid: string) => (await c.query(`select status, counts, voters, anonymous, multiple, seq from public.meeting_polls where poll_id='${pid}'`)).rows[0];
const readable = async (who: string, id: string, role = "authenticated") => { const r = await as(who, `select count(*)::int r from public.meeting_polls where meeting_id='${id}'`, role); return r.msg === "ok" ? (r.r as number) : r.msg; };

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

describe("launching a poll", () => {
  it("only the host, only in an open meeting; a person who is not the host, a guest, a stranger and someone signed out are all refused", async () => {
    const id = await board();
    for (const u of [ADM2, STRANGER, EMP]) expect((await call(u, "meeting_poll_start", id, "Q?", OPTS)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await as(null, `select public.meeting_poll_start('${id}', 'Q?', array['a','b'])`, "anon")).msg).toMatch(/permission denied/);
    const o = await openMeeting(); const g = await guestIn(o);
    expect((await guestCall(g, "meeting_poll_start", o, "Q?", OPTS)).msg).toMatch(/permission denied/);
    const pid = await start(id); expect(await poll(pid)).toMatchObject({ status: "open", counts: [0, 0, 0], voters: 0, seq: 1 });
    await call(ADM, "meeting_poll_close", pid); await call(ADM, "meeting_end", id);
    expect((await call(ADM, "meeting_poll_start", id, "Q?", OPTS)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
  });
  it("checks the words: a question of 1 to 200 characters, 2 to 8 different options of 1 to 100 characters", async () => {
    const id = await board();
    const bad = async (q: string, options: string[] | null, code: string) => expect((await call(ADM, "meeting_poll_start", id, q, options)).msg, `${q.slice(0, 10)} ${JSON.stringify(options)?.slice(0, 40)}`).toContain(code);
    await bad("", ["a", "b"], "MEETING_POLL_QUESTION_INVALID"); await bad("   ", ["a", "b"], "MEETING_POLL_QUESTION_INVALID"); await bad("q".repeat(201), ["a", "b"], "MEETING_POLL_QUESTION_INVALID");
    await bad("Q?", ["only one"], "MEETING_POLL_OPTIONS_INVALID"); await bad("Q?", null, "MEETING_POLL_OPTIONS_INVALID"); await bad("Q?", Array.from({ length: 9 }, (_, i) => `o${i}`), "MEETING_POLL_OPTIONS_INVALID");
    await bad("Q?", ["a", ""], "MEETING_POLL_OPTIONS_INVALID"); await bad("Q?", ["a", "  "], "MEETING_POLL_OPTIONS_INVALID"); await bad("Q?", ["a", "x".repeat(101)], "MEETING_POLL_OPTIONS_INVALID");
    await bad("Q?", ["Same", "same "], "MEETING_POLL_OPTIONS_INVALID");
    expect((await poll((await start(id, { q: "q".repeat(200), options: ["x".repeat(100), "y"] })))).seq).toBe(1);          // the limits themselves are fine
    const id2 = await board(); const pid = await start(id2, { options: Array.from({ length: 8 }, (_, i) => `option ${i}`) }); expect((await poll(pid)).counts).toHaveLength(8);
    const id3 = await board(); const p3 = await start(id3, { q: "Line\nbreak\tq", options: ["a\nb", " c "] });
    expect((await c.query(`select question, options from public.meeting_polls where poll_id='${p3}'`)).rows[0]).toEqual({ question: "Line break q", options: ["a b", "c"] });          // control characters become spaces, ends are trimmed
  });
  it("one poll is open at a time in a meeting; after it is closed another can start; at most 30 in a meeting", async () => {
    const id = await board(); const a = await start(id);
    expect((await call(ADM, "meeting_poll_start", id, "Another?", OPTS)).msg).toContain("MEETING_POLL_ALREADY_OPEN");
    const other = await board(); await start(other);                                             // another meeting is not held up
    await call(ADM, "meeting_poll_close", a); const b = await start(id, { q: "Second?" }); expect((await poll(b)).seq).toBe(2);
    await call(ADM, "meeting_poll_close", b);
    for (let i = 3; i <= 30; i++) { const p = await start(id); await call(ADM, "meeting_poll_close", p); }
    expect((await call(ADM, "meeting_poll_start", id, "Too many?", OPTS)).msg).toContain("MEETING_POLL_TOO_MANY");
  });
  it("is anonymous by default in a meeting with guests and named in the others, unless the host says", async () => {
    const b = await board(), o = await openMeeting();
    expect((await poll(await start(b))).anonymous).toBe(false); expect((await poll(await start(o))).anonymous).toBe(true);
    const b2 = await board(), o2 = await openMeeting();
    expect((await poll(await start(b2, { anonymous: true }))).anonymous).toBe(true); expect((await poll(await start(o2, { anonymous: false }))).anonymous).toBe(false);
  });
});

describe("voting", () => {
  it("a person votes once, changes the vote, and the counts follow; the host votes too; nothing else changes", async () => {
    const id = await board(); const pid = await start(id);
    expect((await call(ADM2, "meeting_poll_vote", pid, [1])).msg).toBe("ok"); expect(await poll(pid)).toMatchObject({ counts: [1, 0, 0], voters: 1 });
    expect((await call(ADM, "meeting_poll_vote", pid, [2])).msg).toBe("ok"); expect(await poll(pid)).toMatchObject({ counts: [1, 1, 0], voters: 2 });
    expect((await call(ADM2, "meeting_poll_vote", pid, [2])).msg).toBe("ok"); expect(await poll(pid)).toMatchObject({ counts: [0, 2, 0], voters: 2 });         // a changed vote moves, it does not add
    expect((await call(ADM2, "meeting_poll_vote", pid, [2])).msg).toBe("ok"); expect(await poll(pid)).toMatchObject({ counts: [0, 2, 0], voters: 2 });         // the same again changes nothing
    expect((await as(ADM2, `select choices r from public.meeting_poll_my_votes('${id}')`)).r).toEqual([2]);
    expect((await as(ADM, `select choices r from public.meeting_poll_my_votes('${id}')`)).r).toEqual([2]);
  });
  it("several choices only where the poll allows them; choices must be real, different and at least one", async () => {
    const id = await board(); const single = await start(id);
    for (const bad of [[], [0], [4], [-1], [1, 2], [1, 1], [null as unknown as number]]) expect((await call(ADM, "meeting_poll_vote", single, bad)).msg, JSON.stringify(bad)).toContain("MEETING_POLL_CHOICE_INVALID");
    expect((await call(ADM, "meeting_poll_vote", single, null)).msg).toContain("MEETING_POLL_CHOICE_INVALID");
    await call(ADM, "meeting_poll_close", single);
    const multi = await start(id, { multiple: true });
    expect((await call(ADM, "meeting_poll_vote", multi, [1, 3])).msg).toBe("ok"); expect((await call(ADM2, "meeting_poll_vote", multi, [3, 2, 1])).msg).toBe("ok");
    expect(await poll(multi)).toMatchObject({ counts: [2, 1, 2], voters: 2 });
    expect((await call(ADM2, "meeting_poll_vote", multi, [2])).msg).toBe("ok"); expect(await poll(multi)).toMatchObject({ counts: [1, 1, 1], voters: 2 });
    expect((await call(ADM2, "meeting_poll_vote", multi, [1, 1])).msg).toContain("MEETING_POLL_CHOICE_INVALID"); expect((await call(ADM2, "meeting_poll_vote", multi, [1, 2, 3, 4])).msg).toContain("MEETING_POLL_CHOICE_INVALID");
  });
  it("a closed poll, a signed-out caller, a stranger, someone not yet let in and an ended meeting accept no vote, and the counts stay as they were", async () => {
    const id = await board(); const pid = await start(id); await call(ADM2, "meeting_poll_vote", pid, [1]);
    expect((await as(null, `select public.meeting_poll_vote('${pid}', array[1])`, "anon")).msg).toMatch(/permission denied/);
    expect((await call(STRANGER, "meeting_poll_vote", pid, [1])).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED"); expect((await call(EMP, "meeting_poll_vote", pid, [1])).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await call(ADM, "meeting_poll_vote", "00000000-0000-0000-0000-000000000000", [1])).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    const o = await openMeeting(); const waiting = await guestIn(o, "Waiting Wendy", false); const op = await start(o);
    expect((await guestCall(waiting, "meeting_poll_vote", op, [1])).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect(await poll(op)).toMatchObject({ voters: 0 });
    await call(ADM, "meeting_poll_close", pid);
    expect((await call(ADM2, "meeting_poll_vote", pid, [2])).msg).toContain("MEETING_POLL_CLOSED"); expect(await poll(pid)).toMatchObject({ counts: [1, 0, 0], voters: 1 });
    const id2 = await board(); const p2 = await start(id2); await call(ADM2, "meeting_poll_vote", p2, [1]); await call(ADM, "meeting_end", id2);
    expect((await call(ADM2, "meeting_poll_vote", p2, [2])).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED"); expect(await poll(p2)).toMatchObject({ counts: [1, 0, 0], voters: 1, status: "closed" });
  });
  it("a person the host removed can neither vote nor read the poll any more; their earlier vote stays in the count", async () => {
    const o = await openMeeting(false); const g = await guestIn(o, "Gone Gary"); const pid = await start(o, { anonymous: false });
    expect((await guestCall(g, "meeting_poll_vote", pid, [1])).msg).toBe("ok"); expect(await readable(g, o, "meeting_guest")).toBe(1);
    await call(ADM, "meeting_remove", o, g);
    expect((await guestCall(g, "meeting_poll_vote", pid, [2])).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED"); expect(await readable(g, o, "meeting_guest")).toBe(0); expect(await poll(pid)).toMatchObject({ counts: [1, 0, 0], voters: 1 });
  });
  it("is limited to 20 submissions by one person in one poll; sending the same choice again is not a change", async () => {
    const id = await board(); const pid = await start(id);
    for (let i = 0; i < 20; i++) expect((await call(ADM2, "meeting_poll_vote", pid, [(i % 2) + 1])).msg, `vote ${i + 1}`).toBe("ok");
    expect((await call(ADM2, "meeting_poll_vote", pid, [3])).msg).toContain("MEETING_POLL_TOO_MANY_CHANGES");
    expect((await call(ADM2, "meeting_poll_vote", pid, [2])).msg).toBe("ok");                                       // the choice it already has: nothing to refuse
    expect((await call(ADM, "meeting_poll_vote", pid, [1])).msg).toBe("ok");                                        // someone else is unaffected
    expect(await poll(pid)).toMatchObject({ counts: [1, 1, 0], voters: 2 });
  });
});

describe("guests", () => {
  it("a guest who is let in sees the poll and its counts, votes and changes the vote; the guest's role cannot write or read anything else of the poll", async () => {
    const o = await openMeeting(false); const g = await guestIn(o); const pid = await start(o, { anonymous: false });
    expect(await readable(g, o, "meeting_guest")).toBe(1);
    expect((await guestCall(g, "meeting_poll_vote", pid, [3])).msg).toBe("ok"); expect(await poll(pid)).toMatchObject({ counts: [0, 0, 1], voters: 1 });
    expect((await guestCall(g, "meeting_poll_vote", pid, [1])).msg).toBe("ok"); expect(await poll(pid)).toMatchObject({ counts: [1, 0, 0], voters: 1 });
    expect((await as(g, `select choices r from public.meeting_poll_my_votes('${o}')`, "meeting_guest")).r).toEqual([1]);
    expect((await as(g, `select count(*) from public.meeting_poll_ballots`, "meeting_guest")).msg).toMatch(/permission denied/);
    expect((await as(g, `select count(*) from public.meeting_poll_salts`, "meeting_guest")).msg).toMatch(/permission denied/);
    expect((await as(g, `update public.meeting_polls set counts = '[9,9,9]'`, "meeting_guest")).msg).toMatch(/permission denied/);
    expect((await guestCall(g, "meeting_poll_close", pid)).msg).toMatch(/permission denied/); expect((await guestCall(g, "meeting_poll_voters", pid)).msg).toMatch(/permission denied/);
    // a guest of another meeting sees nothing of this one
    const o2 = await openMeeting(false); const g2 = await guestIn(o2, "Other Olga");
    expect(await readable(g2, o, "meeting_guest")).toBe(0); expect((await guestCall(g2, "meeting_poll_vote", pid, [1])).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
  });
  it("the poll table is readable by the guest role through its policy, so a guest's realtime feed (which fails as a whole if one table is unreadable) works", async () => {
    const roles = (await c.query(`select roles from pg_policies where schemaname='public' and tablename='meeting_polls' and cmd='SELECT'`)).rows[0].roles as string;
    expect(String(roles)).toContain("meeting_guest"); expect(String(roles)).toContain("authenticated");
    expect((await c.query(`select has_table_privilege('meeting_guest', 'public.meeting_polls', 'select') a, has_table_privilege('meeting_guest', 'public.meeting_polls', 'insert') i, has_table_privilege('authenticated', 'public.meeting_polls', 'update') u, has_table_privilege('authenticated', 'public.meeting_polls', 'delete') d`)).rows[0]).toEqual({ a: true, i: false, u: false, d: false });
  });
});

describe("who can see what", () => {
  it("counts are readable by the people let in, and by no outsider, no one still waiting and no one at all without signing in", async () => {
    const o = await openMeeting(); const waiting = await guestIn(o, "Waiting Wendy", false); const letIn = await guestIn(o, "In Ian"); await start(o);
    expect(await readable(ADM, o)).toBe(1); expect(await readable(letIn, o, "meeting_guest")).toBe(1);
    expect(await readable(waiting, o, "meeting_guest")).toBe(0); expect(await readable(STRANGER, o)).toBe(0); expect(await readable(EMP, o)).toBe(0);
    expect((await as(null, `select count(*) from public.meeting_polls`, "anon")).msg).toMatch(/permission denied/);
  });
  it("the ballots and secrets cannot be read or written by anyone but the functions, and no one can write a poll directly", async () => {
    const id = await board(); const pid = await start(id, { anonymous: true }); await call(ADM2, "meeting_poll_vote", pid, [1]);
    for (const role of ["authenticated", "meeting_guest", "anon"]) for (const t of ["meeting_poll_ballots", "meeting_poll_salts"]) expect((await as(ADM, `select * from public.${t}`, role)).msg, `${role} ${t}`).toMatch(/permission denied/);
    for (const sql of [`insert into public.meeting_polls(meeting_id, seq, question, options, counts, created_by) values ('${id}', 99, 'x', '["a","b"]', '[0,0]', '${ADM}')`, `update public.meeting_polls set question = 'changed'`, `delete from public.meeting_polls`,
                       `insert into public.meeting_poll_ballots(poll_id, voter_key, choices) values ('${pid}', 'x', array[1])`, `delete from public.meeting_poll_ballots`])
      expect((await as(ADM, sql)).msg, sql).toMatch(/permission denied/);
    for (const fn of ["meeting_poll_key", "meeting_polls_on_end"]) expect((await as(ADM, `select public.${fn}(${fn === "meeting_poll_key" ? `'${pid}', '${ADM}'` : ""})`)).msg, fn).toMatch(/permission denied/);
  });
  it("a named poll: the host sees who chose what, with names; no one else can; each person sees only their own choice", async () => {
    const id = await board(); const pid = await start(id, { anonymous: false });
    await call(ADM2, "meeting_poll_vote", pid, [2]); await call(ADM, "meeting_poll_vote", pid, [1]);
    const v = await as(ADM, `select voter_id::text id, display_name n, choices ch from public.meeting_poll_voters('${pid}') order by voter_id`); expect(v.rows).toHaveLength(2);
    expect(v.rows.find((r) => r.id === ADM2)).toMatchObject({ ch: [2] }); expect(v.rows.find((r) => r.id === ADM)).toMatchObject({ ch: [1] }); expect(v.rows.every((r) => typeof r.n === "string" && r.n.length > 0)).toBe(true);
    for (const u of [ADM2, EMP, STRANGER]) expect((await call(u, "meeting_poll_voters", pid)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await as(ADM2, `select count(*)::int r from public.meeting_poll_my_votes('${id}')`)).r).toBe(1); expect((await as(ADM2, `select choices r from public.meeting_poll_my_votes('${id}')`)).r).toEqual([2]);
    expect((await as(STRANGER, `select count(*)::int r from public.meeting_poll_my_votes('${id}')`)).r).toBe(0);
    await call(ADM, "meeting_poll_close", pid); expect((await as(ADM, `select count(*)::int r from public.meeting_poll_voters('${pid}')`)).r).toBe(2);        // still there after it is closed
  });
  it("an anonymous poll: nobody, the host included, can see who chose what; only counts; each person still sees their own choice while it is open", async () => {
    const id = await board(); const pid = await start(id, { anonymous: true });
    await call(ADM2, "meeting_poll_vote", pid, [3]); await call(ADM, "meeting_poll_vote", pid, [3]);
    for (const u of [ADM, ADM2, EMP, STRANGER]) expect((await call(u, "meeting_poll_voters", pid)).msg, u).toMatch(/MEETING_POLL_ANONYMOUS|MEETING_HOST_ONLY/);
    expect((await call(ADM, "meeting_poll_voters", pid)).msg).toContain("MEETING_POLL_ANONYMOUS");
    expect((await as(ADM2, `select choices r from public.meeting_poll_my_votes('${id}')`)).r).toEqual([3]);
    // even the stored ballots do not name anyone: the key is a keyed hash, not the person's id
    const keys = (await c.query(`select voter_key from public.meeting_poll_ballots where poll_id='${pid}'`)).rows.map((r) => r.voter_key as string);
    expect(keys).toHaveLength(2); for (const k of keys) { expect(k).not.toContain(ADM); expect(k).not.toContain(ADM2); expect(k).toMatch(/^[0-9a-f]{64}$/); }
    expect(await poll(pid)).toMatchObject({ counts: [0, 0, 2], voters: 2 });
    // closing throws the secret away: the counts stand, and no one can tell who chose what, not even a person for themself
    await call(ADM, "meeting_poll_close", pid);
    expect((await c.query(`select count(*)::int n from public.meeting_poll_salts where poll_id='${pid}'`)).rows[0].n).toBe(0);
    expect(await poll(pid)).toMatchObject({ counts: [0, 0, 2], voters: 2, status: "closed" });
    expect((await as(ADM2, `select count(*)::int r from public.meeting_poll_my_votes('${id}')`)).r).toBe(0);
    expect((await call(ADM, "meeting_poll_voters", pid)).msg).toContain("MEETING_POLL_ANONYMOUS");
  });
});

describe("closing", () => {
  it("only the host closes it, once; ending the meeting closes it too and the results stay readable by the accounts that were in it, not by people sent away or strangers", async () => {
    const id = await board(); const pid = await start(id);
    for (const u of [ADM2, EMP, STRANGER]) expect((await call(u, "meeting_poll_close", pid)).msg, u).toContain("MEETING_HOST_ONLY");
    expect((await poll(pid)).status).toBe("open");
    await call(ADM2, "meeting_poll_vote", pid, [1]);
    const p2 = await board(); const q2 = await start(p2, { anonymous: true }); await call(ADM2, "meeting_poll_vote", q2, [2]);
    expect((await call(ADM, "meeting_poll_close", pid)).msg).toBe("ok"); expect((await call(ADM, "meeting_poll_close", pid)).msg).toContain("MEETING_POLL_CLOSED");
    expect((await c.query(`select closed_at is not null c from public.meeting_polls where poll_id='${pid}'`)).rows[0].c).toBe(true);
    await call(ADM, "meeting_end", p2);
    expect(await poll(q2)).toMatchObject({ status: "closed", counts: [0, 1, 0] }); expect((await c.query(`select count(*)::int n from public.meeting_poll_salts where poll_id='${q2}'`)).rows[0].n).toBe(0);
    expect(await readable(ADM2, p2)).toBe(1); expect(await readable(ADM, p2)).toBe(1); expect(await readable(STRANGER, p2)).toBe(0);
    const o = await openMeeting(false); const g = await guestIn(o, "Kept Kim"); const stay = await start(o); await call(ADM, "meeting_remove", o, await guestIn(o, "Sent Sam"));
    await call(ADM, "meeting_end", o); expect(await poll(stay)).toMatchObject({ status: "closed" });
    const sent = (await c.query(`select user_id::text u from public.meeting_guests gg join public.meeting_admissions a on a.user_id = gg.guest_id where gg.meeting_id='${o}' and a.status='removed'`)).rows[0].u as string;
    expect(await readable(sent, o, "meeting_guest")).toBe(0); expect(await readable(g, o, "meeting_guest")).toBe(1);        // a guest who was let in can still read while their pass lasts; one sent away cannot
    const b = await board(); const rm = await start(b); await call(ADM, "meeting_remove", b, ADM2); await call(ADM, "meeting_end", b); expect(await readable(ADM2, b)).toBe(0); expect(rm).toBeTruthy();
  });
  it("an administrator account that was invited but never came can read the results after the meeting; a guest who was never let in cannot", async () => {
    const b = await board(); const pid = await start(b); await call(ADM, "meeting_poll_close", pid); await call(ADM, "meeting_end", b);
    const late = await as(ADM, `select public.meeting_create('board', 'Poll late', array['${ADM2}'::uuid]::uuid[], null, 60, null, 'none', false) r`); const lid = late.r as string; await call(ADM, "meeting_request_entry", lid);
    await start(lid); await call(ADM, "meeting_end", lid);          // ADM2 was invited but never came in
    expect(await readable(ADM2, lid)).toBe(1);
    const o = await openMeeting(); const waiting = await guestIn(o, "Never Nina", false); await start(o); await call(ADM, "meeting_end", o); expect(await readable(waiting, o, "meeting_guest")).toBe(0);
  });
});

describe("deleting the meeting", () => {
  it("removes its polls, ballots and secrets with it", async () => {
    const id = await board(); const pid = await start(id, { anonymous: true }); await call(ADM2, "meeting_poll_vote", pid, [1]); const p2 = await start(await (async () => { const x = await board(); return x; })());
    expect((await c.query(`select count(*)::int n from public.meeting_poll_ballots where poll_id='${pid}'`)).rows[0].n).toBe(1);
    expect((await call(ADM, "meeting_delete", id)).msg).toContain("MEETING_END_IT_FIRST"); await call(ADM, "meeting_end", id);
    expect((await call(ADM, "meeting_delete", id)).msg).toBe("ok");
    for (const t of ["meeting_polls", "meeting_poll_ballots", "meeting_poll_salts"]) expect((await c.query(`select count(*)::int n from public.${t} where poll_id='${pid}'`)).rows[0].n, t).toBe(0);
    expect((await c.query(`select count(*)::int n from public.meeting_polls where poll_id='${p2}'`)).rows[0].n).toBe(1);          // another meeting's poll is not touched
  });
});

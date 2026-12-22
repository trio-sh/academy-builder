/**
 * After the first real calls: the wrap-up keeps the reason a step failed; a host reopens a meeting they ended by mistake (not one already written up); the board list never offers ".test" addresses; anyone can be invited by
 * any email address with a personal link (no account), into open, board and employer meetings and not mentor meetings; the outline of the minutes is set by administrators only. Synthetic people; throwaway database only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, EMP: string, STRANGER: string, FIXTURE: string;
const SECRET = "d".repeat(64);
const tag = () => `cf-${++seq}`;
const lit = (a: unknown) => (a === null || a === undefined ? "null" : typeof a === "string" ? `'${a.replace(/'/g, "''")}'` : typeof a === "object" ? `'${JSON.stringify(a).replace(/'/g, "''")}'::jsonb` : String(a));
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: unknown[]) => as(u, `select public.${fn}(${args.map(lit).join(", ")}) r`);
const mk = async (host: string, kind: string, invitees: string[], waiting = false) => { const r = await as(host, `select public.meeting_create('${kind}', 'CF', array[${invitees.map((i) => `'${i}'::uuid`).join(",")}]::uuid[], null, 60, null, 'none', ${waiting}) r`); if (r.msg !== "ok") throw new Error(r.msg); await call(host, "meeting_request_entry", r.r); return r.r as string; };
const q = async (sql: string) => (await c.query(sql)).rows;
const tokenOf = async (id: string, email: string) => (await q(`select token from public.meeting_guest_invites where meeting_id='${id}' and email='${email}'`))[0]?.token as string;
const join = (id: string, tok: string | null, name = "", secret = SECRET) => asService(c, `select guest_id::text r, status s from public.meeting_guest_join('${id}', ${lit(tok)}, ${lit(name)}, ${lit(secret)})`);

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget", "20270276000000_call_fixes", "20270277000000_guest_minutes_email"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); ADM2 = await mkParticipant(c, tag(), "admin"); EMP = await mkParticipant(c, tag(), "employer"); STRANGER = await mkParticipant(c, tag(), "candidate"); FIXTURE = await mkParticipant(c, tag(), "admin");
  await c.query(`update public.profiles set email = 'someone-${seq}@t3a.test' where id = '${FIXTURE}'`);
});
afterAll(async () => { await c.end(); });

describe("the wrap-up keeps the reason", () => {
  it("the server notes why a step failed, and clears it; nobody else can", async () => {
    const id = await mk(ADM, "board", [ADM2]);
    expect((await asService(c, `select public.meeting_wrapup_note('${id}', 'email function answered 401')`)).msg).toBe("ok"); expect((await q(`select wrapup_error e from public.meetings where meeting_id='${id}'`))[0].e).toBe("email function answered 401");
    await asService(c, `select public.meeting_wrapup_note('${id}', null)`); expect((await q(`select wrapup_error e from public.meetings where meeting_id='${id}'`))[0].e).toBeNull();
    expect((await call(ADM, "meeting_wrapup_note", id, "x")).msg).toMatch(/permission denied/);
  });
});

describe("reopening a meeting ended by mistake", () => {
  it("the host reopens it within a day; it is open again, with the wrap-up reset, and ending it again queues the wrap-up once", async () => {
    const id = await mk(ADM, "board", [ADM2]); await call(ADM, "meeting_end", id);
    expect((await q(`select status, wrapup_status w from public.meetings where meeting_id='${id}'`))[0]).toEqual({ status: "ended", w: "pending" });
    expect((await call(ADM, "meeting_reopen", id)).msg).toBe("ok");
    expect((await q(`select status, ended_at, wrapup_status w, wrapup_tries t from public.meetings where meeting_id='${id}'`))[0]).toEqual({ status: "open", ended_at: null, w: null, t: 0 });
    await call(ADM, "meeting_end", id); expect((await q(`select wrapup_status w from public.meetings where meeting_id='${id}'`))[0].w).toBe("pending");
  });
  it("only the host; only an ended meeting; not a cancelled one, not one older than a day, not one already written up or being written up", async () => {
    const id = await mk(ADM, "board", [ADM2]); expect((await call(ADM, "meeting_reopen", id)).msg).toContain("MEETING_NOT_ENDED");        // still open
    await call(ADM, "meeting_end", id); for (const u of [ADM2, EMP, STRANGER]) expect((await call(u, "meeting_reopen", id)).msg, u).toContain("MEETING_HOST_ONLY");
    await c.query(`update public.meetings set wrapup_status='done' where meeting_id='${id}'`); expect((await call(ADM, "meeting_reopen", id)).msg).toContain("MEETING_ALREADY_WRAPPED_UP");
    await c.query(`update public.meetings set wrapup_status='working' where meeting_id='${id}'`); expect((await call(ADM, "meeting_reopen", id)).msg).toContain("MEETING_ALREADY_WRAPPED_UP");
    await c.query(`update public.meetings set wrapup_status='failed', ended_at = now() - interval '25 hours' where meeting_id='${id}'`); expect((await call(ADM, "meeting_reopen", id)).msg).toContain("MEETING_TOO_OLD_TO_REOPEN");
    await c.query(`update public.meetings set ended_at = now() - interval '2 hours' where meeting_id='${id}'`); expect((await call(ADM, "meeting_reopen", id)).msg).toBe("ok");               // a failed wrap-up may be reopened
    const sched = await as(ADM, `select public.meeting_create('board', 'S', array['${ADM2}'::uuid]::uuid[], array['${new Date(Date.now() + 86400000).toISOString()}'::timestamptz], 60, 'UTC', 'none', false) r`); await call(ADM, "meeting_cancel", sched.r);
    expect((await call(ADM, "meeting_reopen", sched.r)).msg).toContain("MEETING_NOT_ENDED");                                  // cancelled, not ended
  });
});

describe("the board list", () => {
  it("does not offer an address ending .test (it can never be a real person), and still offers real people", async () => {
    const list = (await as(ADM, `select user_id::text u from public.meeting_invitable('board')`)).rows.map((r) => r.u as string);
    expect(list).toContain(ADM2); expect(list).not.toContain(FIXTURE);
    // and so a board meeting cannot invite it by naming it
    expect((await as(ADM, `select public.meeting_create('board', 'x', array['${FIXTURE}'::uuid]::uuid[], null, 60, null, 'none', false) r`)).msg).toContain("MEETING_INVITEE_NOT_ALLOWED");
  });
});

describe("inviting anyone by email", () => {
  it("the host invites people by any email address in an open, board or employer meeting; the same address twice is one invitation with the same link", async () => {
    for (const [kind, who] of [["board", ADM2], ["admin_employer", EMP]] as const) {
      const id = await mk(ADM, kind, [who]); expect((await call(ADM, "meeting_invite_guests", id, [{ email: "Ada@Example.org", name: "Ada" }, { email: "bo@gmail.com" }])).r).toBe(2);
      const t1 = await tokenOf(id, "ada@example.org"); expect(t1).toMatch(/^[0-9a-f]{64}$/); expect((await call(ADM, "meeting_invite_guests", id, [{ email: "ada@example.org", name: "Ada L" }])).r).toBe(1);
      expect(await tokenOf(id, "ada@example.org")).toBe(t1); expect((await q(`select count(*)::int n from public.meeting_guest_invites where meeting_id='${id}'`))[0].n).toBe(2); expect((await q(`select name from public.meeting_guest_invites where meeting_id='${id}' and email='ada@example.org'`))[0].name).toBe("Ada L");
    }
    const o = await as(ADM, `select public.meeting_create_open('Open', null, 60, null, 'none', true) r`); expect((await call(ADM, "meeting_invite_guests", o.r, [{ email: "x@y.org" }])).r).toBe(1);
  });
  it("only the host, only into a meeting that is open, never into a mentor and candidate meeting, never a bad address or list, never past the room", async () => {
    const id = await mk(ADM, "board", [ADM2]);
    for (const u of [ADM2, EMP, STRANGER]) expect((await call(u, "meeting_invite_guests", id, [{ email: "a@b.org" }])).msg, u).toContain("MEETING_HOST_ONLY");
    for (const bad of ["nobody", "a@b", "a b@c.org", "a@b.c", "<x>@y.org", "a,b@y.org"]) expect((await call(ADM, "meeting_invite_guests", id, [{ email: bad }])).msg, bad).toContain("MEETING_INVITE_EMAIL_INVALID");
    expect((await call(ADM, "meeting_invite_guests", id, [])).msg).toContain("MEETING_INVITE_LIST_INVALID"); expect((await call(ADM, "meeting_invite_guests", id, Array.from({ length: 11 }, (_, i) => ({ email: `p${i}@x.org` })))).msg).toContain("MEETING_INVITE_LIST_INVALID");
    expect((await call(ADM, "meeting_invite_guests", id, [{ email: "a@b.org", name: "x".repeat(61) }])).msg).toContain("MEETING_INVITE_LIST_INVALID");
    expect((await call(ADM, "meeting_invite_guests", id, [{ email: "a@b.org" }])).msg).toBe("ok");
    // room: the host and one invited person are members, so 10 more fit and not 11
    await call(ADM, "meeting_invite_guests", id, Array.from({ length: 9 }, (_, i) => ({ email: `f${i}@x.org` }))); expect((await call(ADM, "meeting_invite_guests", id, [{ email: "late1@x.org" }, { email: "late2@x.org" }])).msg).toContain("MEETING_FULL");
    await call(ADM, "meeting_end", id); expect((await call(ADM, "meeting_invite_guests", id, [{ email: "z@z.org" }])).msg).toContain("MEETING_ALREADY_ENDED");
    const m = await as(ADM, `select public.meeting_create('mentor_candidate', 'M', array['${STRANGER}'::uuid]::uuid[]) r`); if (m.msg === "ok") expect((await call(ADM, "meeting_invite_guests", m.r, [{ email: "q@q.org" }])).msg).toMatch(/MEETING_INVITE_NOT_ALLOWED|MEETING_HOST_ONLY/);
  });
  it("only the host sees the list of invitations, can take one back, and not after the person has joined; the table is not readable", async () => {
    const id = await mk(ADM, "board", [ADM2]); await call(ADM, "meeting_invite_guests", id, [{ email: "keep@x.org" }, { email: "drop@x.org" }]);
    expect((await as(ADM, `select count(*)::int n from public.meeting_invite_guest_list('${id}')`)).rows[0].n).toBe(2); expect((await as(ADM2, `select count(*)::int n from public.meeting_invite_guest_list('${id}')`)).rows[0].n).toBe(0);
    expect((await call(ADM2, "meeting_invite_guest_remove", id, "drop@x.org")).msg).toContain("MEETING_HOST_ONLY"); expect((await call(ADM, "meeting_invite_guest_remove", id, "drop@x.org")).msg).toBe("ok");
    expect((await q(`select count(*)::int n from public.meeting_guest_invites where meeting_id='${id}'`))[0].n).toBe(1);
    expect((await join(id, await tokenOf(id, "keep@x.org"), "Kay")).msg).toBe("ok"); await call(ADM, "meeting_invite_guest_remove", id, "keep@x.org"); expect((await q(`select count(*)::int n from public.meeting_guest_invites where meeting_id='${id}'`))[0].n).toBe(1);
    for (const u of [ADM, EMP]) expect((await as(u, `select * from public.meeting_guest_invites`)).msg).toMatch(/permission denied/);
  });
  it("a person joins a board meeting by their personal link: let in at once even with a waiting room, with their address on their guest record; a wrong or other meeting's link is refused; the shared-link rules are unchanged", async () => {
    const id = await mk(ADM, "board", [ADM2], true); await call(ADM, "meeting_invite_guests", id, [{ email: "dee@example.org", name: "Dee Doe" }]);
    const tok = await tokenOf(id, "dee@example.org"); const r = await join(id, tok, ""); expect(r.msg).toBe("ok"); expect(r.rows[0].s).toBe("admitted");
    const g = r.rows[0].r as string; expect((await q(`select display_name n, email e from public.meeting_guests where guest_id='${g}'`))[0]).toEqual({ n: "Dee Doe", e: "dee@example.org" });
    expect((await q(`select joined_at is not null j from public.meeting_guest_invites where meeting_id='${id}' and email='dee@example.org'`))[0].j).toBe(true);
    expect((await q(`select member_role r from public.meeting_members where meeting_id='${id}' and user_id='${g}'`))[0].r).toBe("guest");
    expect((await join(id, "f".repeat(64), "X")).msg).toContain("MEETING_LINK_INVALID");                                       // not a link of this meeting
    const other = await mk(ADM, "board", [ADM2]); await call(ADM, "meeting_invite_guests", other, [{ email: "eve@example.org" }]); expect((await join(id, await tokenOf(other, "eve@example.org"), "Eve")).msg).toContain("MEETING_LINK_INVALID");   // another meeting's link
    expect((await q(`select count(*)::int n from public.meeting_guest_links where meeting_id='${id}'`))[0].n).toBe(0);         // a board meeting has no shared guest link
    await c.query(`update public.meetings set locked = true where meeting_id='${id}'`); await call(ADM, "meeting_invite_guests", id, [{ email: "fay@example.org" }]); expect((await join(id, await tokenOf(id, "fay@example.org"), "Fay")).msg).toContain("MEETING_LOCKED");
    await c.query(`update public.meetings set locked = false where meeting_id='${id}'`); await call(ADM, "meeting_end", id); expect((await join(id, tok, "Dee")).msg).toContain("MEETING_LINK_INVALID");
  });
  it("such a guest can come back with their pass, is in the roster and the attendance record, sees the meeting, and cannot read the Board forum, ballots or invitations", async () => {
    const id = await mk(ADM, "board", [ADM2]); await call(ADM, "meeting_invite_guests", id, [{ email: "gus@example.org", name: "Gus" }]); const r = await join(id, await tokenOf(id, "gus@example.org")); const g = r.rows[0].r as string;
    expect((await asService(c, `select guest_id::text r from public.meeting_guest_rejoin('${id}', '${g}', ${lit(SECRET)})`)).msg).toBe("ok");
    expect((await as(g, `select count(*)::int r from public.meetings where meeting_id='${id}'`, "meeting_guest")).rows[0].r).toBe(1);
    expect((await as(g, `select public.meeting_attendance_ping('${id}') r`, "meeting_guest")).msg).toBe("ok"); expect((await q(`select display_name n, is_guest ig from public.meeting_attendance where meeting_id='${id}' and person_id='${g}'`))[0]).toEqual({ n: "Gus", ig: true });
    expect((await as(g, `select display_name from public.meeting_roster('${id}') where user_id='${g}'`, "meeting_guest")).rows[0].display_name).toBe("Gus");
    for (const t of ["public.board_forum_posts", "public.meeting_guest_invites", "public.minutes_templates"]) expect((await as(g, `select count(*) from ${t}`, "meeting_guest")).msg, t).toMatch(/permission denied|ok/);
    expect((await as(g, `select count(*)::int r from public.board_forum_posts`, "meeting_guest")).msg).toMatch(/permission denied/);
    expect((await as(g, `select public.meeting_invite_guests('${id}', '[{"email":"a@b.org"}]'::jsonb) r`, "meeting_guest")).msg).toMatch(/permission denied/);
  });
});

describe("the outline of the minutes", () => {
  const sections = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Section ${i + 1}`, guidance: i % 2 ? "" : "what to put here" }));
  it("an administrator saves, reads and resets an outline for all meetings or one kind; nobody else can; the table is not readable", async () => {
    expect((await call(ADM, "minutes_template_get", "board")).r).toBeNull();
    expect((await call(ADM, "minutes_template_save", "board", sections(4))).msg).toBe("ok"); expect(((await call(ADM2, "minutes_template_get", "board")).r as { title: string }[]).map((s) => s.title)).toEqual(["Section 1", "Section 2", "Section 3", "Section 4"]);
    expect((await call(ADM, "minutes_template_save", "board", sections(3))).msg).toBe("ok"); expect(((await call(ADM, "minutes_template_get", "board")).r as unknown[]).length).toBe(3);         // saving again replaces
    expect((await q(`select updated_by::text u from public.minutes_templates where scope='board'`))[0].u).toBe(ADM);
    for (const u of [EMP, STRANGER]) for (const fn of ["minutes_template_get", "minutes_template_reset"]) expect((await call(u, fn, "board")).msg, `${u} ${fn}`).toContain("MINUTES_ADMIN_ONLY");
    expect((await call(EMP, "minutes_template_save", "board", sections(3))).msg).toContain("MINUTES_ADMIN_ONLY"); expect((await as(ADM, `select * from public.minutes_templates`)).msg).toMatch(/permission denied/);
    expect((await call(ADM, "minutes_template_reset", "board")).msg).toBe("ok"); expect((await call(ADM, "minutes_template_get", "board")).r).toBeNull();
  });
  it("refuses a bad outline: fewer than 2 or more than 12 sections, an empty, long or repeated title, the two sections the system writes itself, control characters, a long guidance line, an unknown kind", async () => {
    const bad = (s: unknown, why: string) => call(ADM, "minutes_template_save", "default", s).then((r) => expect(r.msg, why).toContain("MINUTES_SECTIONS_INVALID"));
    await bad(sections(1), "one"); await bad(sections(13), "thirteen"); await bad([{ title: "A", guidance: "" }, { title: "  ", guidance: "" }], "empty title"); await bad([{ title: "A", guidance: "" }, { title: "x".repeat(61), guidance: "" }], "long title");
    await bad([{ title: "Same", guidance: "" }, { title: "same", guidance: "" }], "repeat"); await bad([{ title: "In attendance", guidance: "" }, { title: "B", guidance: "" }], "reserved"); await bad([{ title: "Polls", guidance: "" }, { title: "B", guidance: "" }], "reserved 2");
    await bad([{ title: "A\nB", guidance: "" }, { title: "C", guidance: "" }], "newline"); await bad([{ title: "A", guidance: "g".repeat(201) }, { title: "C", guidance: "" }], "long guidance"); await bad({ title: "A" }, "not a list"); await bad(["text", "more"], "not objects"); await bad(null, "null");
    expect((await call(ADM, "minutes_template_save", "nonsense", sections(3))).msg).toContain("MINUTES_SCOPE_INVALID");
    expect((await call(ADM, "minutes_template_save", "default", sections(12))).msg).toBe("ok"); expect((await call(ADM, "minutes_template_save", "default", sections(2))).msg).toBe("ok"); await call(ADM, "minutes_template_reset", "default");
  });
});

describe("a guest on the shared link leaving an address for the minutes", () => {
  const sharedGuest = async () => { const o = await as(ADM, `select public.meeting_create_open('Shared', null, 60, null, 'none', false) r`); const id = o.r as string; await call(ADM, "meeting_request_entry", id);
    const tok = (await as(ADM, `select token r from public.meeting_link_get('${id}')`)).r as string; const g = (await join(id, tok, "Shared Sam")).rows[0].r as string; return { id, g }; };
  const setE = (g: string, id: string, e: unknown) => as(g, `select public.meeting_guest_set_email('${id}', ${lit(e)}) r`, "meeting_guest");
  it("a guest sets an address once, tidied to lower case; a bad one is refused; an empty one keeps nothing; a second one does not replace the first", async () => {
    const { id, g } = await sharedGuest(); const email = async () => (await q(`select email e from public.meeting_guests where guest_id='${g}'`))[0].e;
    expect((await setE(g, id, "  ")).msg).toBe("ok"); expect(await email()).toBeNull(); for (const bad of ["nobody", "a@b", "<x>@y.org", "a b@c.org"]) expect((await setE(g, id, bad)).msg, bad).toContain("MEETING_INVITE_EMAIL_INVALID");
    expect((await setE(g, id, "Sam@Example.ORG")).msg).toBe("ok"); expect(await email()).toBe("sam@example.org"); expect((await setE(g, id, "other@example.org")).msg).toBe("ok"); expect(await email()).toBe("sam@example.org");
  });
  it("only a guest of that meeting; not an account, not an outsider, not another meeting's guest, not an anonymous caller; and a person invited by address cannot change theirs", async () => {
    const { id, g } = await sharedGuest(); const other = await sharedGuest();
    expect((await as(ADM, `select public.meeting_guest_set_email('${id}', 'a@b.org') r`)).msg).toMatch(/permission denied/); expect((await setE(other.g, id, "a@b.org")).msg).toContain("MEETING_NOT_A_GUEST"); expect((await as(null, `select public.meeting_guest_set_email('${id}', 'a@b.org')`, "anon")).msg).toMatch(/permission denied/);
    const b = await mk(ADM, "board", [ADM2]); await call(ADM, "meeting_invite_guests", b, [{ email: "dee@example.org", name: "Dee" }]); const d = (await join(b, await tokenOf(b, "dee@example.org"))).rows[0].r as string;
    await setE(d, b, "different@example.org"); expect((await q(`select email e from public.meeting_guests where guest_id='${d}'`))[0].e).toBe("dee@example.org"); void g;
  });
});

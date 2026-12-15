/**
 * Meetings, phase 4: guest links. An administrator makes an open meeting and a link; a guest joins through the server, gets a person of their own in that one meeting and a role that can reach that meeting and
 * nothing else. Synthetic people; throwaway database only (with a stand-in realtime schema).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { asRole, asService, connect, mkParticipant, run } from "./helpers";

let c: pg.Client; let seq = 0;
let ADM: string, ADM2: string, EMP: string, MENT: string, CAND: string;
const tag = () => `gl-${++seq}`;
const SECRET = "a".repeat(64);
const lit = (a: unknown) => (a === null || a === undefined ? "null" : typeof a === "string" ? `'${a.replace(/'/g, "''")}'` : String(a));
const as = (u: string | null, sql: string, role = "authenticated") => asRole(c, role, u, sql);
const call = (u: string, fn: string, ...args: unknown[]) => as(u, `select public.${fn}(${args.map(lit).join(", ")}) r`);
const guestCall = (g: string, fn: string, ...args: unknown[]) => as(g, `select public.${fn}(${args.map(lit).join(", ")}) r`, "meeting_guest");
const open = async (u = ADM, waiting = true) => { const r = await as(u, `select public.meeting_create_open('Guest meeting', null, 60, null, 'none', ${waiting}) r`); if (r.msg !== "ok") throw new Error(r.msg); return r.r as string; };
const token = async (id: string) => (await as(ADM, `select token r from public.meeting_link_get('${id}')`)).r as string;
const joinSql = (id: string, tok: string | null, name = "Guest Gail", secret: string | null = SECRET) => `select guest_id::text r, status s from public.meeting_guest_join('${id}', ${lit(tok)}, ${lit(name)}, ${lit(secret)})`;
const join = async (id: string, tok?: string | null, name?: string) => asService(c, joinSql(id, tok === undefined ? await token(id) : tok, name));
const guest = async (id: string, name = "Guest Gail") => { const r = await join(id, undefined, name); if (r.msg !== "ok") throw new Error(r.msg); return r.r as string; };
const status = async (id: string, u: string) => (await c.query(`select status from public.meeting_admissions where meeting_id='${id}' and user_id='${u}'`)).rows[0]?.status ?? null;
const count = async (who: string, role: string, sql: string) => { const r = await as(who, `select count(*)::int r from (${sql}) q`, role); return r.msg === "ok" ? (r.r as number) : r.msg; };

beforeAll(async () => {
  c = await connect();
  await c.query(`create schema if not exists realtime;
    create table if not exists realtime.messages (id uuid default gen_random_uuid(), topic text, extension text, payload jsonb, event text, private boolean default true);
    create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    alter table realtime.messages enable row level security; grant usage on schema realtime to authenticated; grant select, insert on realtime.messages to authenticated;`);
  for (const f of ["20270259000000_meetings", "20270260000000_meetings_realtime_status", "20270261000000_meetings_phase2", "20270262000000_meetings_email_and_size", "20270263000000_meetings_transcripts", "20270264000000_meetings_wrapup_and_board_forum", "20270265000000_meetings_guest_links", "20270266000000_meetings_recording", "20270267000000_board_members", "20270268000000_meetings_attendance_and_reschedule", "20270268100000_attendance_forget"]) await c.query(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
  ADM = await mkParticipant(c, tag(), "admin"); ADM2 = await mkParticipant(c, tag(), "admin"); EMP = await mkParticipant(c, tag(), "employer"); MENT = await mkParticipant(c, tag(), "mentor"); CAND = await mkParticipant(c, tag());
});
afterAll(async () => { await c.end(); });

describe("starting an open meeting", () => {
  it("is for administrators; the host is the only member; a waiting room is on unless turned off; the transcript starts off", async () => {
    const id = await open();
    const m = (await c.query(`select kind, waiting_room, transcribe, host_id::text from public.meetings where meeting_id='${id}'`)).rows[0]; expect(m).toEqual({ kind: "open", waiting_room: true, transcribe: false, host_id: ADM });
    expect((await c.query(`select user_id::text, member_role from public.meeting_members where meeting_id='${id}'`)).rows).toEqual([{ user_id: ADM, member_role: "host" }]);
    expect((await c.query(`select waiting_room from public.meetings where meeting_id='${await open(ADM, false)}'`)).rows[0].waiting_room).toBe(false);
    for (const u of [EMP, MENT, CAND]) expect((await call(u, "meeting_create_open", "x")).msg, u).toContain("MEETING_ADMIN_ONLY");
    expect((await as(null, `select public.meeting_create_open('x')`, "anon")).msg).toMatch(/permission denied/);
    expect((await call(ADM, "meeting_create_open", "")).msg).toContain("MEETING_TITLE_INVALID");
  });
  it("can be scheduled once or repeating with the same checks as other meetings", async () => {
    const soon = new Date(Date.now() + 86400000).toISOString(), later = new Date(Date.now() + 2 * 86400000).toISOString();
    const r = await as(ADM, `select public.meeting_create_open('Series', array['${soon}','${later}']::timestamptz[], 30, 'Europe/London', 'daily', true) r`); expect(r.msg).toBe("ok");
    expect((await c.query(`select count(*)::int n, min(series_index) lo, max(series_index) hi from public.meetings where title='Series' and host_id='${ADM}'`)).rows[0].n).toBeGreaterThanOrEqual(2);
    expect((await as(ADM, `select public.meeting_create_open('x', array['${later}','${soon}']::timestamptz[], 30, 'Europe/London', 'daily') r`)).msg).toContain("MEETING_STARTS_OUT_OF_ORDER");
    expect((await as(ADM, `select public.meeting_create_open('x', array['2020-01-01T00:00:00Z']::timestamptz[], 30, 'Europe/London', 'none') r`)).msg).toContain("MEETING_START_IN_THE_PAST");
    expect((await as(ADM, `select public.meeting_create_open('x', array['${soon}']::timestamptz[], 30, 'Not/AZone', 'none') r`)).msg).toContain("MEETING_TIMEZONE_INVALID");
  });
});

describe("the guest link", () => {
  it("only the host reads or makes it; it stays the same until renewed; revoking turns it off and asking again makes a new one", async () => {
    const id = await open(); const t1 = await token(id); expect(t1).toMatch(/^[0-9a-f]{64}$/); expect(await token(id)).toBe(t1);
    expect((await call(ADM, "meeting_link_state", id)).r).toBe(true);
    const t2 = (await as(ADM, `select token r from public.meeting_link_get('${id}', true)`)).r; expect(t2).not.toBe(t1);
    expect((await join(id, t1)).msg).toContain("MEETING_LINK_INVALID");             // the old link no longer works
    await call(ADM, "meeting_link_revoke", id); expect((await call(ADM, "meeting_link_state", id)).r).toBe(false); expect((await join(id, t2)).msg).toContain("MEETING_LINK_INVALID");
    const t3 = await token(id); expect(t3).not.toBe(t2); expect((await join(id, t3)).msg).toBe("ok");
    for (const u of [ADM2, EMP]) for (const fn of ["meeting_link_get", "meeting_link_revoke", "meeting_link_state"]) expect((await call(u, fn, id)).msg, `${u} ${fn}`).toContain("MEETING_HOST_ONLY");
    expect((await as(null, `select * from public.meeting_link_get('${id}')`, "anon")).msg).toMatch(/permission denied/);
    expect((await as(ADM, `select token from public.meeting_guest_links`)).msg).toMatch(/permission denied/);
  });
  it("is only for open meetings, and not for one that has ended", async () => {
    const b = await as(ADM, `select public.meeting_create('board','B', array['${ADM2}']::uuid[]) r`); expect((await call(ADM, "meeting_link_get", b.r)).msg).toContain("MEETING_LINK_NOT_ALLOWED");
    const id = await open(); await call(ADM, "meeting_end", id); expect((await call(ADM, "meeting_link_get", id)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
  });
  it("lasts 24 hours for an instant meeting and until two hours after the end for a scheduled one", async () => {
    const id = await open(); await token(id);
    const h = (await c.query(`select extract(epoch from (expires_at - now()))/3600 h from public.meeting_guest_links where meeting_id='${id}'`)).rows[0].h; expect(Number(h)).toBeGreaterThan(23.9); expect(Number(h)).toBeLessThan(24.1);
    const soon = new Date(Date.now() + 3600000).toISOString();
    const s = (await as(ADM, `select public.meeting_create_open('Sched', array['${soon}']::timestamptz[], 60, 'Europe/London', 'none') r`)).r as string; await token(s);
    const d = (await c.query(`select extract(epoch from (l.expires_at - (m.starts_at + interval '60 minutes')))/3600 h from public.meeting_guest_links l join public.meetings m using (meeting_id) where l.meeting_id='${s}'`)).rows[0].h; expect(Number(d)).toBeCloseTo(2, 1);
  });
});

describe("a guest arrives", () => {
  it("joins with the right link, into the waiting room, or straight in when the host has none; only the server can do it", async () => {
    const w = await open(); const r = await join(w); expect(r.msg).toBe("ok"); expect((await c.query(`select status from public.meeting_admissions where meeting_id='${w}' and user_id='${r.r}'`)).rows[0].status).toBe("waiting");
    const n = await open(ADM, false); const g = await join(n); expect((await status(n, g.r as string))).toBe("admitted");
    expect((await c.query(`select member_role from public.meeting_members where meeting_id='${w}' and user_id='${r.r}'`)).rows[0].member_role).toBe("guest");
    for (const [u, role] of [[EMP, "authenticated"], [ADM, "authenticated"], [null, "anon"]] as const) expect((await as(u, joinSql(w, "x".repeat(64)), role)).msg, role).toMatch(/permission denied/);
    expect((await as(r.r as string, joinSql(w, "x".repeat(64)), "meeting_guest")).msg).toMatch(/permission denied/);
  });
  it("is refused with a wrong, short, other meeting's or expired link, a blank or long name, a locked, ended, too-early or full meeting, and too many in an hour", async () => {
    const id = await open(), other = await open(); const t = await token(id), to = await token(other);
    for (const bad of [null, "", "short", "f".repeat(64), to]) expect((await join(id, bad)).msg, String(bad)).toContain("MEETING_LINK_INVALID");
    expect((await asService(c, joinSql(id, t, "  \n ", SECRET))).msg).toContain("MEETING_GUEST_NAME_INVALID"); expect((await asService(c, joinSql(id, t, "x".repeat(61), SECRET))).msg).toContain("MEETING_GUEST_NAME_INVALID");
    expect((await asService(c, joinSql(id, t, "Ok", "short"))).msg).toContain("MEETING_LINK_INVALID");
    expect((await asService(c, joinSql(id, t, "Gail\u0007\nSmith", SECRET))).msg).toBe("ok");
    expect((await c.query(`select display_name from public.meeting_guests where meeting_id='${id}'`)).rows[0].display_name).toBe("Gail Smith");
    await run(c, `update public.meeting_guest_links set expires_at = now() - interval '1 second' where meeting_id='${id}'`); expect((await asService(c, joinSql(id, t))).msg).toContain("MEETING_LINK_INVALID");
    const lk = await open(); const tk = await token(lk); await call(ADM, "meeting_set_locked", lk, true); expect((await asService(c, joinSql(lk, tk))).msg).toContain("MEETING_LOCKED");
    const en = await open(); const te = await token(en); await call(ADM, "meeting_end", en); expect((await asService(c, joinSql(en, te))).msg).toContain("MEETING_LINK_INVALID");
    const far = new Date(Date.now() + 5 * 86400000).toISOString(); const fm = (await as(ADM, `select public.meeting_create_open('Far', array['${far}']::timestamptz[], 60, 'Europe/London', 'none') r`)).r as string; const tf = await token(fm);
    expect((await asService(c, joinSql(fm, tf))).msg).toContain("MEETING_NOT_STARTED_YET");
    const full = await open(); const tfull = await token(full); for (let i = 0; i < 11; i++) expect((await asService(c, joinSql(full, tfull, `G${i}`))).msg).toBe("ok");
    expect((await asService(c, joinSql(full, tfull, "Too many"))).msg).toContain("MEETING_FULL");
    const rate = await open(); const tr = await token(rate); await run(c, `update public.meetings set waiting_room=false where meeting_id='${rate}'`);
    for (let i = 0; i < 30; i++) await run(c, `insert into public.meeting_guests(meeting_id, display_name, secret_hash) values ('${rate}', 'R${i}', '${SECRET}')`);
    expect((await asService(c, joinSql(rate, tr))).msg).toContain("MEETING_GUEST_RATE");
  });
  it("a person who is not real cannot be added to a meeting", async () => {
    const id = await open();
    expect((await asService(c, `insert into public.meeting_members(meeting_id, user_id, member_role) values ('${id}', gen_random_uuid(), 'guest')`)).msg).toContain("MEETING_MEMBER_UNKNOWN");
    const g = await guest(await open()); expect((await asService(c, `insert into public.meeting_members(meeting_id, user_id, member_role) values ('${id}', '${g}', 'guest')`)).msg).toContain("MEETING_MEMBER_UNKNOWN");   // a guest of another meeting
  });
  it("comes back with the secret, not without it, and not once sent away or after the meeting ends", async () => {
    const id = await open(); const g = await guest(id);
    const rj = (secret: string, meeting = id, who = g) => asService(c, `select status s, display_name n from public.meeting_guest_rejoin('${meeting}', '${who}', '${secret}')`);
    expect((await rj(SECRET)).msg).toBe("ok"); expect((await rj("b".repeat(64))).msg).toContain("MEETING_LINK_INVALID"); expect((await rj(SECRET, await open())).msg).toContain("MEETING_LINK_INVALID");
    await call(ADM, "meeting_deny", id, g); expect((await rj(SECRET)).msg).toContain("MEETING_ENTRY_REFUSED");
    const id2 = await open(); const g2 = await guest(id2); await call(ADM, "meeting_admit", id2, g2); await call(ADM, "meeting_remove", id2, g2);
    expect((await rj(SECRET, id2, g2)).msg).toContain("MEETING_ENTRY_REFUSED");
    const id3 = await open(); const g3 = await guest(id3); await call(ADM, "meeting_end", id3); expect((await rj(SECRET, id3, g3)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
  });
});

describe("what a guest can reach", () => {
  it("their own meeting and nothing else: not another meeting, not accounts, not notes, not the link or guest tables, not the forum", async () => {
    const mine = await open(ADM, false), other = await open(ADM, false); const g = await guest(mine); await call(ADM, "meeting_post_message", other, "other");
    expect(await count(g, "meeting_guest", `select 1 from public.meetings where meeting_id='${mine}'`)).toBe(1);
    expect(await count(g, "meeting_guest", `select 1 from public.meetings where meeting_id='${other}'`)).toBe(0);
    expect(await count(g, "meeting_guest", `select 1 from public.meetings`)).toBe(1);
    expect(await count(g, "meeting_guest", `select 1 from public.meeting_admissions where meeting_id='${other}'`)).toBe(0);
    for (const t of ["profiles", "meeting_notes", "meeting_guests", "meeting_guest_links", "board_forum_posts", "candidate_profiles", "mentor_assignments", "app_email_log"]) expect(await count(g, "meeting_guest", `select 1 from public.${t}`), t).toMatch(/permission denied/);
    expect((await as(g, `insert into public.meeting_messages(meeting_id, sender_id, body) values ('${mine}','${g}','forged')`, "meeting_guest")).msg).toMatch(/permission denied/);
    expect((await as(g, `update public.meetings set title='x'`, "meeting_guest")).msg).toMatch(/permission denied/);
  });
  it("waiting is not being in: nothing of the call is readable and nothing can be done until the host lets them in", async () => {
    const id = await open(ADM, true); const g = await guest(id); await call(ADM, "meeting_request_entry", id); await call(ADM, "meeting_post_message", id, "host says hi");
    expect(await count(g, "meeting_guest", `select 1 from public.meeting_messages where meeting_id='${id}'`)).toBe(0);
    expect((await guestCall(g, "meeting_post_message", id, "let me in")).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await guestCall(g, "meeting_raise_hand", id)).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await guestCall(g, "meeting_can_join", id)).r).toBe(false);
    expect((await guestCall(g, "meeting_roster", id)).r).toBeDefined();
    await call(ADM, "meeting_admit", id, g);
    expect((await guestCall(g, "meeting_can_join", id)).r).toBe(true); expect(await count(g, "meeting_guest", `select 1 from public.meeting_messages where meeting_id='${id}'`)).toBe(1);
    expect((await guestCall(g, "meeting_post_message", id, "thank you")).msg).toBe("ok"); expect((await guestCall(g, "meeting_raise_hand", id)).msg).toBe("ok");
    expect((await c.query(`select sender_id::text from public.meeting_messages where meeting_id='${id}' and body='thank you'`)).rows[0].sender_id).toBe(g);      // under the guest's own id
  });
  it("cannot use any host power, and cannot start, end, delete or administer anything", async () => {
    const id = await open(ADM, false); const g = await guest(id); const g2 = await guest(id, "Other Guest");
    for (const [fn, args] of [["meeting_mute", [id, g2]], ["meeting_mute_all", [id]], ["meeting_remove", [id, g2]], ["meeting_admit", [id, g2]], ["meeting_deny", [id, g2]], ["meeting_set_locked", [id, true]], ["meeting_set_waiting_room", [id, false]],
      ["meeting_end", [id]], ["meeting_delete", [id]], ["meeting_set_transcription", [id, true]], ["meeting_delete_transcript", [id]], ["meeting_link_get", [id]], ["meeting_link_revoke", [id]], ["meeting_create_open", ["x"]], ["board_forum_post", ["general", "x"]]] as [string, unknown[]][])
      expect((await guestCall(g, fn, ...args)).msg, fn).toMatch(/permission denied/);
    expect((await as(g, `select public.meeting_create('board', 'x', array[]::uuid[])`, "meeting_guest")).msg).toMatch(/permission denied/);
    expect((await guestCall(g, "meeting_lower_hand", id, g2)).msg).not.toBe("ok");        // not another person's hand
  });
  it("the roster names everyone in the meeting, guests and accounts, with no email addresses, to people in it only", async () => {
    const id = await open(ADM, false); const g = await guest(id, "Guest Gail");
    const names = async (who: string, role: string) => (await as(who, `select display_name n, member_role r from public.meeting_roster('${id}') order by 1`, role)).rows;
    expect((await names(g, "meeting_guest")).map((r: any) => r.n)).toContain("Guest Gail"); expect((await names(g, "meeting_guest")).length).toBe(2); expect((await names(g, "meeting_guest")).map((r: any) => r.r).sort()).toEqual(["guest", "host"]);
    expect((await names(ADM, "authenticated")).length).toBe(2); expect((await names(ADM2, "authenticated"))).toEqual([]); expect((await names(EMP, "authenticated"))).toEqual([]);
    expect(JSON.stringify(await names(g, "meeting_guest"))).not.toMatch(/@/);
    const other = await guest(await open(ADM, false)); expect(await names(other, "meeting_guest")).toEqual([]);          // a guest of another meeting
  });
  it("the host's powers work on a guest, and once removed the guest reads and does nothing", async () => {
    const id = await open(ADM, true); const g = await guest(id);
    expect((await call(ADM, "meeting_admit", id, g)).msg).toBe("ok"); expect((await call(ADM, "meeting_mute", id, g)).msg).toBe("ok");
    expect((await c.query(`select host_muted from public.meeting_mutes where meeting_id='${id}' and user_id='${g}'`)).rows[0].host_muted).toBe(true);
    expect(await count(g, "meeting_guest", `select 1 from public.meeting_mutes where meeting_id='${id}'`)).toBe(1);
    expect((await guestCall(g, "meeting_unmute_self", id)).msg).toBe("ok"); expect((await c.query(`select host_muted from public.meeting_mutes where meeting_id='${id}' and user_id='${g}'`)).rows[0].host_muted).toBe(false);
    expect((await call(ADM, "meeting_remove", id, g)).msg).toBe("ok");
    expect(await count(g, "meeting_guest", `select 1 from public.meeting_messages where meeting_id='${id}'`)).toBe(0);
    expect((await guestCall(g, "meeting_post_message", id, "still here")).msg).toContain("MEETING_NOT_A_MEMBER_OR_ENDED"); expect((await guestCall(g, "meeting_request_entry", id)).msg).toContain("MEETING_ENTRY_REFUSED");
    expect((await guestCall(g, "meeting_can_join", id)).r).toBe(false);
  });
  it("the call's channel: open to a guest who is let in, closed while waiting, after removal, at the end, and on any other meeting's channel", async () => {
    const send = async (who: string, role: string, topic: string) => { await c.query("begin"); let msg = "ok"; try { await c.query(`set local role ${role}`); await c.query(`select set_config('request.jwt.claims', '${JSON.stringify({ role, sub: who })}', true), set_config('request.jwt.claim.sub', '${who}', true), set_config('realtime.topic', '${topic}', true)`); await c.query(`insert into realtime.messages(topic, extension, payload, event, private) values ('${topic}', 'broadcast', '{}'::jsonb, 'signal', true)`); } catch (e: any) { msg = e.message; } await c.query(msg === "ok" ? "commit" : "rollback"); return msg; };
    const id = await open(ADM, true), other = await open(ADM, false); const g = await guest(id);
    expect(await send(g, "meeting_guest", `meeting:${id}`)).toMatch(/row-level security/);                   // waiting
    await call(ADM, "meeting_admit", id, g); expect(await send(g, "meeting_guest", `meeting:${id}`)).toBe("ok");
    expect(await send(g, "meeting_guest", `meeting:${other}`)).toMatch(/row-level security/);
    await call(ADM, "meeting_remove", id, g); expect(await send(g, "meeting_guest", `meeting:${id}`)).toMatch(/row-level security/);
    const id2 = await open(ADM, false); const g2 = await guest(id2); expect(await send(g2, "meeting_guest", `meeting:${id2}`)).toBe("ok"); await call(ADM, "meeting_end", id2); expect(await send(g2, "meeting_guest", `meeting:${id2}`)).toMatch(/row-level security/);
  });
  it("captions: a guest who is let in has their words taken down under their own id (unless they say no) and can read the live captions, but never the notes", async () => {
    const id = await open(ADM, false); const g = await guest(id); await call(ADM, "meeting_set_transcription", id, true);
    expect((await guestCall(g, "meeting_add_caption", id, "hello from outside")).msg).toBe("ok");
    expect((await c.query(`select speaker_id::text from public.meeting_captions where meeting_id='${id}'`)).rows[0].speaker_id).toBe(g);
    expect(await count(g, "meeting_guest", `select 1 from public.meeting_captions where meeting_id='${id}'`)).toBe(1);
    await asService(c, `insert into public.meeting_notes(meeting_id, body) values ('${id}', 'Notes that guests must not read')`);
    expect(await count(g, "meeting_guest", `select 1 from public.meeting_notes`)).toMatch(/permission denied/);
    expect((await guestCall(g, "meeting_set_my_consent", id, false)).msg).toBe("ok"); expect((await guestCall(g, "meeting_add_caption", id, "no longer")).msg).toContain("MEETING_TRANSCRIPT_OFF");
    expect((await guestCall(g, "meeting_post_message", id, "x".repeat(10))).msg).toBe("ok");
  });
  it("deleting the meeting deletes its guests and its link", async () => {
    const id = await open(); const g = await guest(id); await call(ADM, "meeting_end", id); expect((await call(ADM, "meeting_delete", id)).msg).toBe("ok");
    expect((await c.query(`select (select count(*) from public.meeting_guests where meeting_id='${id}')::int a, (select count(*) from public.meeting_guest_links where meeting_id='${id}')::int b, (select count(*) from public.meeting_members where user_id='${g}')::int c`)).rows[0]).toEqual({ a: 0, b: 0, c: 0 });
  });
});

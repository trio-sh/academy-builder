/**
 * The app's email function: not a mail relay. A signed-in person can only send the invitation or reminder of a meeting they host, to the people invited, in words fixed on the server; the server alone can send
 * raw mail; limits apply and every send is logged; what people typed is escaped; the invitation carries a calendar file.
 */
import { describe, it, expect, vi } from "vitest";
import { handle, isServerToken, LIMIT_PER_MEETING_PER_HOUR, LIMIT_PER_SENDER_PER_HOUR, type Deps, type LoadedMeeting, type LoadedSummary, type Mail } from "../../supabase/functions/send-email/handler";
import { renderMeetingMail, esc, whenText } from "../../supabase/functions/send-email/render";

const ID = "3f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f01";
const NOW = new Date("2027-03-01T12:00:00Z");
const meeting = (o: Partial<LoadedMeeting> = {}): LoadedMeeting => ({
  host_id: "host", host_name: "Dr. Host", status: "open",
  guests: [{ id: "g1", email: "ada@example.org", name: "Ada" }, { id: "g2", email: "bo@example.org", name: "Bo" }],
  mail: { kind: "admin_employer", title: "Hiring review", waiting_room: true, occurrences: [{ meeting_id: ID, starts_at: "2027-03-16T14:00:00Z", duration_minutes: 45, timezone: "Europe/London", series_index: 1 }] }, ...o,
});
const summary = (o: Partial<LoadedSummary> = {}): LoadedSummary => ({ host_id: "host", title: "Board <b>review</b>", kind: "board", notes: "Summary\n- They agreed & moved on.", attendees: [{ id: "a", email: "ada@example.org", name: "Ada" }, { id: "b", email: "bo@example.org", name: "Bo" }], ...o });
function mk(o: Partial<Deps> & { m?: LoadedMeeting | null; sm?: LoadedSummary | null } = {}) {
  const sent: Mail[] = []; const logs: any[] = []; const marked: any[] = [];
  const deps: Deps = {
    getUser: async () => ({ id: "host" }), isServiceKey: (a) => a === "Bearer SERVICE", loadMeeting: async () => (o.m === undefined ? meeting() : o.m), loadSummary: async () => (o.sm === undefined ? summary() : o.sm),
    sentSince: async () => 0, markInvited: async (id, e) => { marked.push([id, e]); }, log: async (e) => { logs.push(e); }, send: async (m) => { sent.push(m); }, appUrl: "https://the3rdacademy.com", now: () => NOW, ...o,
  };
  return { deps, sent, logs, marked };
}
const req = (body: unknown, auth: string | null = "Bearer user-token", method = "POST") => new Request("https://x.test/send-email", { method, headers: { "Content-Type": "application/json", ...(auth === null ? {} : { Authorization: auth }) }, body: method === "POST" ? JSON.stringify(body) : undefined });
const out = async (r: Response) => ({ status: r.status, body: await r.json().catch(() => null) });

describe("who may send what", () => {
  it("the host sends an invitation to each invited person, with a calendar file, and each send is logged", async () => {
    const { deps, sent, logs } = mk();
    const r = await out(await handle(req({ kind: "meeting_invite", meeting_id: ID }), deps));
    expect(r.status).toBe(200); expect(r.body).toEqual({ sent: 2, failed: [], skipped: 0 , host_copy: false });
    expect(sent.map((m) => m.to)).toEqual(["ada@example.org", "bo@example.org"]);
    expect(sent[0].subject).toMatch(/^Invitation: Hiring review/); expect(sent[0].html).toContain(`https://the3rdacademy.com/meet/${ID}`);
    expect(sent[0].attachments![0]).toMatchObject({ filename: "meeting.ics", contentType: expect.stringContaining("text/calendar") });
    expect(sent[0].attachments![0].content).toContain("DTSTART:20270316T140000Z");
    expect(logs.map((l) => [l.kind, l.to_email, l.status, l.sent_by, l.meeting_id])).toEqual([["meeting_invite", "ada@example.org", "sent", "host", ID], ["meeting_invite", "bo@example.org", "sent", "host", ID]]);
  });
  it("a reminder says so", async () => {
    const { deps, sent } = mk(); await handle(req({ kind: "meeting_reminder", meeting_id: ID }), deps);
    expect(sent[0].subject).toMatch(/^Reminder: /); expect(sent[0].html).toContain("A reminder");
  });
  it("nobody else can: not a guest, not a stranger; and a meeting that is not theirs looks like one that does not exist", async () => {
    for (const uid of ["g1", "stranger"]) { const { deps, sent } = mk({ getUser: async () => ({ id: uid }) }); const r = await out(await handle(req({ kind: "meeting_invite", meeting_id: ID }), deps)); expect(r.status, uid).toBe(404); expect(sent).toEqual([]); }
    const { deps } = mk({ m: null }); expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }), deps)).status).toBe(404);
  });
  it("needs a signed-in person; a bad token, no token and a made-up id are refused before anything is read", async () => {
    const loadMeeting = vi.fn(); const { deps, sent } = mk({ loadMeeting });
    expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }, null), deps)).status).toBe(401);
    expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }, "Basic abc"), deps)).status).toBe(401);
    const { deps: d2 } = mk({ getUser: async () => null, loadMeeting }); expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }), d2)).status).toBe(401);
    const { deps: d3 } = mk({ getUser: async () => { throw new Error("down"); }, loadMeeting }); expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }), d3)).status).toBe(401);
    for (const meeting_id of [undefined, 5, "nope", ID + "x", `${ID}'; drop`]) expect((await handle(req({ kind: "meeting_invite", meeting_id }), deps)).status).toBe(400);
    expect(loadMeeting).not.toHaveBeenCalled(); expect(sent).toEqual([]);
  });
  it("sends nothing for an ended meeting", async () => {
    const { deps, sent } = mk({ m: meeting({ status: "ended" }) }); expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }), deps)).status).toBe(409); expect(sent).toEqual([]);
  });
  it("is not a relay: an ordinary user cannot send raw mail to anyone, in any words; only the server can", async () => {
    const attack = { kind: "raw", to: "victim@example.org", subject: "Win a prize", html: "<a href=evil>click</a>" };
    const { deps, sent } = mk(); const r = await out(await handle(req(attack, "Bearer user-token"), deps));
    expect(r.status).toBe(403); expect(sent).toEqual([]);
    expect((await handle(req({ to: "victim@example.org", subject: "x", html: "y" }), deps)).status).toBe(400);       // the old open form is gone
    const ok = await out(await handle(req(attack, "Bearer SERVICE"), deps)); expect(ok.status).toBe(200); expect(sent[0].to).toBe("victim@example.org");
    sent.length = 0; await handle(req({ ...attack, subject: "x".repeat(500) }, "Bearer SERVICE"), deps); expect(sent[0].subject.length).toBe(200);
    expect((await handle(req({ ...attack, to: "not an address" }, "Bearer SERVICE"), deps)).status).toBe(400);
    expect((await handle(req({ ...attack, to: "a@b.co, c@d.co" }, "Bearer SERVICE"), deps)).status).toBe(400);
  });
  it("only POST, and the browser's preflight", async () => {
    const { deps } = mk(); expect((await handle(req({}, "Bearer x", "GET"), deps)).status).toBe(405); expect((await handle(req({}, null, "OPTIONS"), deps)).status).toBe(204);
  });
});

describe("limits", () => {
  it("stops a sender who has sent too many in the hour, and a meeting that has had too many", async () => {
    const a = mk({ sentSince: async (_s, _t, mid) => (mid ? 0 : LIMIT_PER_SENDER_PER_HOUR - 1) });
    expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }), a.deps)).status).toBe(429); expect(a.sent).toEqual([]);
    const b = mk({ sentSince: async (_s, _t, mid) => (mid ? LIMIT_PER_MEETING_PER_HOUR - 1 : 0) });
    expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }), b.deps)).status).toBe(429);
    const c = mk({ sentSince: async () => 0 }); expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }), c.deps)).status).toBe(200);
  });
});

describe("who is written to", () => {
  it("skips people with no address, a bad address, or an address that can never be delivered (the test accounts), and says how many", async () => {
    const m = meeting({ guests: [{ id: "a", email: "ok@example.org", name: "Ok" }, { id: "b", email: null, name: "None" }, { id: "c", email: "x@t3a.test", name: "Fixture" }, { id: "d", email: "no at sign", name: "Bad" }, { id: "e", email: "a@b.invalid", name: "Inv" }] });
    const { deps, sent } = mk({ m }); const r = await out(await handle(req({ kind: "meeting_invite", meeting_id: ID }), deps));
    expect(sent.map((x) => x.to)).toEqual(["ok@example.org"]); expect(r.body).toEqual({ sent: 1, failed: [], skipped: 4 , host_copy: false });
  });
  it("one failure does not stop the others, is logged, and does not leak the mail server's words", async () => {
    let n = 0; const { deps, sent, logs } = mk({ send: async (m) => { if (n++ === 0) throw new Error("535 bad password hunter2"); sent2.push(m); } }); const sent2: Mail[] = [];
    const r = await out(await handle(req({ kind: "meeting_invite", meeting_id: ID }), deps));
    expect(r.status).toBe(200); expect(r.body).toEqual({ sent: 1, failed: ["Ada"], skipped: 0 , host_copy: false }); expect(sent2.length).toBe(1);
    expect(JSON.stringify(r.body)).not.toContain("hunter2"); expect(JSON.stringify(logs)).not.toContain("hunter2"); expect(logs[0]).toMatchObject({ status: "failed", error: "send_failed" }); void sent;
  });
  it("says so when nothing could be sent at all", async () => {
    const { deps } = mk({ send: async () => { throw new Error("down"); } }); expect((await handle(req({ kind: "meeting_invite", meeting_id: ID }), deps)).status).toBe(502);
  });
});

describe("the words of the email", () => {
  const base = { meeting: meeting().mail, hostName: "Dr. Host", guestName: "Ada", reminder: false, appUrl: "https://the3rdacademy.com/", now: NOW };
  it("escapes everything a person typed", () => {
    const r = renderMeetingMail({ ...base, meeting: { ...base.meeting, title: `<script>alert(1)</script> "quoted" & 'x'` }, hostName: `<b>Evil</b>`, guestName: `<img src=x onerror=alert(1)>` });
    for (const bad of ["<script>", "<b>Evil", "<img"]) expect(r.html).not.toContain(bad);
    expect(r.html).toContain("&lt;script&gt;"); expect(r.html).toContain("&amp;");
    expect(esc(`<a href="x">'&`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
  });
  it("never lets a title break the subject line into extra headers", () => {
    const r = renderMeetingMail({ ...base, meeting: { ...base.meeting, title: "Hello\r\nBcc: all@example.org" } });
    expect(r.subject).not.toMatch(/[\r\n]/);
  });
  it("shows the time in the organiser's zone and in UTC, and the join link with no doubled slash", () => {
    const r = renderMeetingMail(base);
    expect(r.html).toMatch(/14:00 GMT \([^<]*14:00 UTC\)/); expect(r.html).toContain(`https://the3rdacademy.com/meet/${ID}`); expect(r.html).not.toContain("com//meet");
    expect(whenText({ meeting_id: ID, starts_at: "2027-07-15T13:00:00Z", duration_minutes: 30, timezone: "Europe/London", series_index: 1 })).toMatch(/14:00 (BST|GMT\+1).*13:00 UTC/);
  });
  it("a series is one email with every occurrence and one calendar file with every event", () => {
    const occ = [1, 2, 3].map((i) => ({ meeting_id: `3f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f0${i}`, starts_at: `2027-03-${7 + i * 7}T14:00:00Z`, duration_minutes: 45, timezone: "Europe/London", series_index: i }));
    const r = renderMeetingMail({ ...base, meeting: { ...base.meeting, occurrences: occ.reverse() } });
    for (const o of occ) expect(r.html).toContain(`/meet/${o.meeting_id}`);
    expect(r.ics!.match(/BEGIN:VEVENT/g)!.length).toBe(3);
    expect(r.html.indexOf("9f01")).toBeLessThan(r.html.indexOf("9f02"));
  });
  it("an instant meeting has no time and no calendar file; a waiting room is mentioned", () => {
    const r = renderMeetingMail({ ...base, meeting: { ...base.meeting, occurrences: [{ meeting_id: ID, starts_at: null, duration_minutes: null, timezone: null, series_index: null }] } });
    expect(r.ics).toBeNull(); expect(r.html).toContain("Starts when the host opens it"); expect(r.html).toContain("waiting room");
    expect(renderMeetingMail({ ...base, meeting: { ...base.meeting, waiting_room: false } }).html).not.toContain("waiting room");
  });
  it("has a plain-text version too", () => { const r = renderMeetingMail(base); expect(r.text).toContain("Hiring review"); expect(r.text).toContain(`/meet/${ID}`); expect(r.text).not.toContain("<"); });
});


describe("the notes of a meeting, sent to everyone who was in it", () => {
  it("the server sends them to each attendee, once each, with the notes escaped, and logs each send", async () => {
    const { deps, sent, logs } = mk(); const r = await out(await handle(req({ kind: "meeting_summary", meeting_id: ID }, "Bearer SERVICE"), deps));
    expect(r.status).toBe(200); expect(r.body).toEqual({ sent: 2, failed: [], skipped: 0  });
    expect(sent.map((m) => m.to)).toEqual(["ada@example.org", "bo@example.org"]);
    expect(sent[0].subject).toMatch(/^Meeting notes: Board/); expect(sent[0].html).toContain("They agreed &amp; moved on."); expect(sent[0].html).not.toContain("<b>review</b>");
    expect(sent[0].html).toContain(`/meet/${ID}`); expect(sent[0].attachments).toBeUndefined();
    expect(logs.map((l) => [l.kind, l.sent_by, l.status])).toEqual([["meeting_summary", null, "sent"], ["meeting_summary", null, "sent"]]);
  });
  it("the host can send them again; no one else can; an ordinary person cannot have the server's power by asking", async () => {
    const a = mk(); expect((await handle(req({ kind: "meeting_summary", meeting_id: ID }), a.deps)).status).toBe(200); expect(a.sent.length).toBe(2);
    for (const uid of ["guest", "stranger"]) { const b = mk({ getUser: async () => ({ id: uid }) }); expect((await handle(req({ kind: "meeting_summary", meeting_id: ID }), b.deps)).status, uid).toBe(404); expect(b.sent).toEqual([]); }
    const c = mk({ getUser: async () => null }); expect((await handle(req({ kind: "meeting_summary", meeting_id: ID }), c.deps)).status).toBe(401);
    const d = mk(); expect((await handle(req({ kind: "meeting_summary", meeting_id: ID }, null), d.deps)).status).toBe(401);
  });
  it("says so when there are no notes yet, skips unusable addresses, and the host is held to the hourly limit", async () => {
    expect((await handle(req({ kind: "meeting_summary", meeting_id: ID }, "Bearer SERVICE"), mk({ sm: summary({ notes: null }) }).deps)).status).toBe(422);
    const x = mk({ sm: summary({ attendees: [{ id: "a", email: "ok@example.org", name: "Ok" }, { id: "b", email: null, name: "None" }, { id: "c", email: "x@t3a.test", name: "Fixture" }] }) });
    expect((await out(await handle(req({ kind: "meeting_summary", meeting_id: ID }, "Bearer SERVICE"), x.deps))).body).toEqual({ sent: 1, failed: [], skipped: 2  });
    const lim = mk({ sentSince: async () => LIMIT_PER_MEETING_PER_HOUR - 1 }); expect((await handle(req({ kind: "meeting_summary", meeting_id: ID }), lim.deps)).status).toBe(429);
    expect((await handle(req({ kind: "meeting_summary", meeting_id: ID }, "Bearer SERVICE"), mk({ sentSince: async () => 9999 }).deps)).status).toBe(200);   // the server's own wrap-up is not rate limited
    expect((await handle(req({ kind: "meeting_summary", meeting_id: ID }, "Bearer SERVICE"), mk({ sm: null }).deps)).status).toBe(404);
  });
  it("all failing is a 502 that names who could not be reached, without the mail server's words", async () => {
    const { deps } = mk({ send: async () => { throw new Error("535 secret"); } }); const r = await out(await handle(req({ kind: "meeting_summary", meeting_id: ID }, "Bearer SERVICE"), deps));
    expect(r.status).toBe(502); expect(r.body).toEqual({ sent: 0, failed: ["Ada", "Bo"], skipped: 0  }); expect(JSON.stringify(r.body)).not.toContain("535");
  });
});

describe("a changed time and a cancellation", () => {
  const moved = () => meeting({ mail: { kind: "board", title: "Board review", waiting_room: false, occurrences: [{ meeting_id: ID, starts_at: "2027-03-20T15:00:00Z", duration_minutes: 30, timezone: "Europe/London", series_index: null, schedule_version: 2 }] } });
  it("the host sends a time-changed email to everyone invited: new time, the link, and a calendar file with the same event and a higher version so it replaces the earlier entry", async () => {
    const { deps, sent, logs } = mk({ m: moved() }); const r = await out(await handle(req({ kind: "meeting_updated", meeting_id: ID }), deps));
    expect(r.status).toBe(200); expect(r.body).toEqual({ sent: 2, failed: [], skipped: 0 , host_copy: false });
    expect(sent[0].subject).toMatch(/^Time changed: Board review/); expect(sent[0].html).toContain("changed the time"); expect(sent[0].html).toContain(`/meet/${ID}`); expect(sent[0].html).toContain("replaces the earlier entry");
    const ics = sent[0].attachments![0]; expect(ics.contentType).toContain("method=PUBLISH"); expect(ics.content).toContain(`UID:${ID}@the3rdacademy.com`); expect(ics.content).toContain("SEQUENCE:2"); expect(ics.content).toContain("STATUS:CONFIRMED"); expect(ics.content).toContain("DTSTART:20270320T150000Z");
    expect(logs.every((l) => l.kind === "meeting_updated" && l.status === "sent")).toBe(true);
  });
  it("a cancellation says so, has no join link, and its calendar file cancels the event", async () => {
    const { deps, sent } = mk({ m: { ...moved(), status: "ended", cancelled: true } }); const r = await out(await handle(req({ kind: "meeting_cancelled", meeting_id: ID }), deps));
    expect(r.status).toBe(200); expect(sent[0].subject).toMatch(/^Cancelled: Board review/); expect(sent[0].html).toContain("cancelled"); expect(sent[0].html).not.toContain("/meet/"); expect(sent[0].text).not.toContain("/meet/");
    const ics = sent[0].attachments![0]; expect(ics.contentType).toContain("method=CANCEL"); expect(ics.content).toContain("METHOD:CANCEL"); expect(ics.content).toContain("STATUS:CANCELLED"); expect(ics.content).toContain(`UID:${ID}@the3rdacademy.com`);
  });
  it("only the host; a cancellation notice only for a meeting that is cancelled; a time change only for one still open; never to the server's raw sending", async () => {
    expect((await out(await handle(req({ kind: "meeting_updated", meeting_id: ID }), mk({ m: { ...moved(), host_id: "other" } }).deps))).status).toBe(404);
    expect((await out(await handle(req({ kind: "meeting_cancelled", meeting_id: ID }), mk({ m: moved() }).deps))).status).toBe(409);                              // open, not cancelled
    expect((await out(await handle(req({ kind: "meeting_updated", meeting_id: ID }), mk({ m: { ...moved(), status: "ended" } }).deps))).status).toBe(409);
    expect((await out(await handle(req({ kind: "meeting_updated", meeting_id: ID }, null), mk({ m: moved() }).deps))).status).toBe(401);
    const asked: boolean[] = []; await handle(req({ kind: "meeting_updated", meeting_id: ID }), mk({ m: moved(), loadMeeting: async (_id, only) => { asked.push(!!only); return moved(); } }).deps); expect(asked).toEqual([true]);   // about this one meeting, not the whole series
  });
  it("what a person typed is escaped in these emails too, and the rate limits apply", async () => {
    const { deps, sent } = mk({ m: { ...moved(), host_name: "<img src=x>", mail: { ...moved().mail, title: "A <script>x</script> B" } } }); await handle(req({ kind: "meeting_updated", meeting_id: ID }), deps);
    expect(sent[0].html).not.toContain("<script>"); expect(sent[0].html).not.toContain("<img src=x>");
    const limited = mk({ m: moved(), sentSince: async () => LIMIT_PER_MEETING_PER_HOUR }); expect((await out(await handle(req({ kind: "meeting_updated", meeting_id: ID }), limited.deps))).status).toBe(429); expect(limited.sent).toHaveLength(0);
  });
});

describe("the server's own key", () => {
  const KEY = "sb_secret_" + "k".repeat(30);
  it("is an exact match with the secret key, with or without 'Bearer'; anything else is not the server", () => {
    expect(isServerToken(`Bearer ${KEY}`, KEY)).toBe(true); expect(isServerToken(KEY, KEY)).toBe(true); expect(isServerToken(`bearer   ${KEY}`, KEY)).toBe(true);
    expect(isServerToken(`Bearer ${KEY}x`, KEY)).toBe(false); expect(isServerToken(`Bearer ${KEY.slice(0, -1)}`, KEY)).toBe(false); expect(isServerToken("Bearer " + "z".repeat(KEY.length), KEY)).toBe(false); expect(isServerToken("Bearer ", KEY)).toBe(false);
  });
  it("a token that only claims to be the server's is not believed (a made-up signed-looking token with role service_role)", () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url"); const forged = `${b64({ alg: "HS256" })}.${b64({ role: "service_role" })}.sig`;
    expect(isServerToken(`Bearer ${forged}`, KEY)).toBe(false);          // only the exact secret key is the server
  });
  it("is never true when the server has no key configured", () => { expect(isServerToken("Bearer ", undefined)).toBe(false); expect(isServerToken("Bearer abc", "")).toBe(false); expect(isServerToken("Bearer undefined", undefined)).toBe(false); });
});

describe("the host's copy, personal invitations and minutes to guests", () => {
  const withHost = (o: Partial<LoadedMeeting> = {}) => meeting({ host: { id: "host", email: "kenny@the3rdacademy.com", name: "Kenny" }, ...o });
  it("the invitation email also goes to the host, as 'your meeting' with the link and who was invited; a reminder does not", async () => {
    const { deps, sent, logs } = mk({ m: withHost() }); const r = await out(await handle(req({ kind: "meeting_invite", meeting_id: ID }), deps));
    expect(r.body).toEqual({ sent: 2, failed: [], skipped: 0, host_copy: true }); expect(sent.map((m) => m.to)).toEqual(["ada@example.org", "bo@example.org", "kenny@the3rdacademy.com"]);
    const mine = sent[2]; expect(mine.subject).toMatch(/^Your meeting: Hiring review/); expect(mine.html).toContain(`/meet/${ID}`); expect(mine.html).toContain("Keep this email"); expect(mine.html).toContain("Ada, Bo"); expect(mine.html).not.toContain("has invited you");
    expect(logs.map((l) => l.kind)).toEqual(["meeting_invite", "meeting_invite", "meeting_invite_host"]);
    const rem = mk({ m: withHost() }); await handle(req({ kind: "meeting_reminder", meeting_id: ID }), rem.deps); expect(rem.sent.map((m) => m.to)).toEqual(["ada@example.org", "bo@example.org"]);
  });
  it("a host with no usable address (a test account) simply gets no copy; a copy that cannot be sent does not fail the invitations", async () => {
    const t = mk({ m: withHost({ host: { id: "host", email: "x@t3a.test", name: "T" } }) }); expect((await out(await handle(req({ kind: "meeting_invite", meeting_id: ID }), t.deps))).body.host_copy).toBe(false); expect(t.sent).toHaveLength(2);
    const bad = mk({ m: withHost(), send: async (m) => { if (m.to.startsWith("kenny")) throw new Error("smtp"); bad.sent.push(m); } }); const r = await out(await handle(req({ kind: "meeting_invite", meeting_id: ID }), bad.deps));
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ sent: 2, host_copy: false }); expect(bad.logs.at(-1)).toMatchObject({ kind: "meeting_invite_host", status: "failed" });
  });
  const inv = (o: Partial<{ email: string; name: string; token: string; emailed: boolean }> = {}) => ({ email: "dee@example.org", name: "Dee", token: "t".repeat(64), emailed: false, ...o });
  it("a personal invitation goes to each address invited, with its own link and a calendar file, once; they are marked as emailed; sending again only on request", async () => {
    const m = withHost({ invites: [inv(), inv({ email: "eve@gmail.com", name: "", token: "u".repeat(64) }), inv({ email: "old@example.org", emailed: true })] });
    const a = mk({ m }); const r = await out(await handle(req({ kind: "meeting_guest_invite", meeting_id: ID }), a.deps));
    expect(r.body).toMatchObject({ sent: 2, failed: [], skipped: 1 }); expect(a.sent.map((x) => x.to)).toEqual(["dee@example.org", "eve@gmail.com"]); expect(a.marked).toEqual([[ID, ["dee@example.org", "eve@gmail.com"]]]);
    expect(a.sent[0].html).toContain(`https://the3rdacademy.com/join/${ID}#k=${"t".repeat(64)}`); expect(a.sent[1].html).toContain("u".repeat(64)); expect(a.sent[0].html).toContain("You do not need an account"); expect(a.sent[0].html).not.toContain("u".repeat(64));      // each person's link is their own
    expect(a.sent[0].attachments![0].content).toContain("DTSTART:20270316T140000Z"); expect(a.logs.every((l) => l.kind === "meeting_guest_invite" && l.status === "sent")).toBe(true);
    const again = mk({ m }); expect((await out(await handle(req({ kind: "meeting_guest_invite", meeting_id: ID, resend: true }), again.deps))).body.sent).toBe(3);
  });
  it("only the host, only into a meeting that is open and of a kind that allows it, never to a test address, within the limits; what a person typed is escaped", async () => {
    const m = withHost({ invites: [inv()] });
    expect((await out(await handle(req({ kind: "meeting_guest_invite", meeting_id: ID }), mk({ m: { ...m, host_id: "other" } }).deps))).status).toBe(404);
    expect((await out(await handle(req({ kind: "meeting_guest_invite", meeting_id: ID }), mk({ m: { ...m, status: "ended" } }).deps))).status).toBe(409);
    expect((await out(await handle(req({ kind: "meeting_guest_invite", meeting_id: ID }), mk({ m: { ...m, mail: { ...m.mail, kind: "mentor_candidate" } } }).deps))).body).toEqual({ error: "meeting_not_invitable" });
    expect((await out(await handle(req({ kind: "meeting_guest_invite", meeting_id: ID }, null), mk({ m }).deps))).status).toBe(401);
    const t = mk({ m: withHost({ invites: [inv({ email: "z@t3a.test" })] }) }); expect((await out(await handle(req({ kind: "meeting_guest_invite", meeting_id: ID }), t.deps))).body).toMatchObject({ sent: 0, skipped: 1 }); expect(t.sent).toHaveLength(0);
    const lim = mk({ m, sentSince: async () => LIMIT_PER_MEETING_PER_HOUR }); expect((await out(await handle(req({ kind: "meeting_guest_invite", meeting_id: ID }), lim.deps))).status).toBe(429);
    const e = mk({ m: withHost({ host_name: "<img src=x>", invites: [inv({ name: "<script>x</script>" })] }) }); await handle(req({ kind: "meeting_guest_invite", meeting_id: ID }), e.deps); expect(e.sent[0].html).not.toContain("<script>"); expect(e.sent[0].html).not.toContain("<img src=x>");
  });
  it("the minutes go to guests who gave an address, with an invitation to create an account and no link to a meeting page they cannot open; to people with an account as before", async () => {
    const sm = summary({ attendees: [{ id: "a", email: "ada@example.org", name: "Ada" }, { id: "g", email: "gus@example.org", name: "Gus", guest: true }] });
    const { deps, sent } = mk({ sm }); const r = await out(await handle(req({ kind: "meeting_summary", meeting_id: ID }, "Bearer SERVICE"), deps)); expect(r.body.sent).toBe(2);
    const acct = sent.find((m) => m.to === "ada@example.org")!, guest = sent.find((m) => m.to === "gus@example.org")!;
    expect(acct.html).toContain("The full transcript is on the meeting page"); expect(acct.html).not.toContain("get-started");
    expect(guest.html).toContain("without an account"); expect(guest.html).toContain("https://the3rdacademy.com/get-started"); expect(guest.html).not.toContain("full transcript is on the meeting page"); expect(guest.text).toContain("https://the3rdacademy.com/get-started"); expect(guest.text).not.toContain("/meet/");
  });
});

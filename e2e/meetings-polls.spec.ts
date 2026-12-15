/**
 * Meeting polls in real browsers (fake camera and microphone; a stand-in for the browser's speech recogniser) against the live project, test accounts only. The host (an administrator) starts a poll in a
 * meeting with an employer: it appears live for the employer, who votes and changes the vote while the counts move for both; a named poll shows the host who voted what and shows the employer only counts;
 * only one poll is open at a time; closing makes the results final; an anonymous poll shows the host nothing but counts; ending the meeting closes the open one; both stay readable afterwards and are in the
 * notes (the real AI service; the polls section is written by the system). A second test does the same with a guest with no account through a link (anonymous by default), including live updates in the guest's own
 * feed and a phone sized screen. A third checks a real guest pass at the database's door. Every meeting a test makes is ended and deleted again.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
const token = (who: string) => { const s = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8")); for (const o of s.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string; throw new Error(`no ${who} session`); };
const rpc = async (who: string, fn: string, args: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" }, body: JSON.stringify(args) }); const t = await r.text(); return { status: r.status, body: t, json: (() => { try { return JSON.parse(t); } catch { return null; } })() }; };
const get = async (who: string, path: string) => { const r = await fetch(`${SUPABASE}/rest/v1/${path}`, { headers: { apikey: ANON, Authorization: `Bearer ${token(who)}` } }); return { status: r.status, json: await r.json().catch(() => null) }; };
const guestFn = async (body: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/functions/v1/meeting-guest`, { method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
const asGuest = (pass: string, path: string, init: RequestInit = {}) => fetch(`${SUPABASE}${path}`, { ...init, headers: { apikey: ANON, Authorization: `Bearer ${pass}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
const stamp = Date.now().toString(36);

const made: string[] = [];
test.afterEach(async () => { while (made.length) { const id = made.pop()!; await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id }); } });

const FAKE = () => {
  const w = window as any; w.__sr = [];
  w.SpeechRecognition = class { lang = ""; continuous = false; interimResults = false; onresult: any = null; onerror: any = null; onend: any = null; running = false; constructor() { w.__sr.push(this); } start() { this.running = true; } stop() { this.running = false; } abort() { this.running = false; } };
  w.__say = (text: string) => { const r = [...w.__sr].reverse().find((x: any) => x.running); if (!r) return false; r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] }); return true; };
};
async function person(browser: Browser, who: string | null, viewport?: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ ...(who ? { storageState: `e2e/.auth/${who}.json` } : {}), permissions: ["camera", "microphone"], ...(viewport ? { viewport } : {}) });
  const page = await ctx.newPage(); await page.addInitScript(FAKE); return { ctx, page };
}
const join = async (page: Page) => { await page.getByTestId("meeting-join").click(); await expect(page.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 }); };
const openPanel = async (p: Page) => { if (!(await p.getByTestId("polls-panel").isVisible())) await p.getByTestId("ctl-polls").click(); await expect(p.getByTestId("polls-panel")).toBeVisible(); };
const card = (p: Page, status: "open" | "closed" = "open") => p.locator(`[data-testid="poll-card"][data-status="${status}"]`).first();
const figure = (p: Page, n: number, status: "open" | "closed" = "open") => card(p, status).getByTestId(`poll-figure-${n}`);
async function launch(p: Page, q: string, options: string[], o: { multiple?: boolean; anonymous?: boolean } = {}) {
  await openPanel(p); await p.getByTestId("poll-start").click(); await p.getByTestId("poll-question").fill(q);
  for (let i = 2; i < options.length; i++) await p.getByTestId("poll-add-option").click();
  for (let i = 0; i < options.length; i++) await p.getByTestId(`poll-option-${i + 1}`).fill(options[i]);
  if (o.multiple) await p.getByTestId("poll-multiple").check();
  if (o.anonymous !== undefined) await p.getByTestId("poll-anonymous").setChecked(o.anonymous);
  await p.getByTestId("poll-launch").click(); await expect(card(p)).toBeVisible({ timeout: 20000 });
}

test.describe("meeting polls", () => {
  test("an administrator polls an employer: appears live, votes change live, named and anonymous polls, one at a time, closing is final, ending closes, results stay and are in the notes", async ({ browser }) => {
    test.setTimeout(420000);
    const a = await person(browser, "admin"), e = await person(browser, "employer");
    await a.page.goto("/meetings"); await expect(a.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("mt-kind").selectOption("admin_employer"); await a.page.getByTestId("mt-title").fill(`E2E polls ${stamp}`); await a.page.getByTestId("mt-email").uncheck();
    const emp = a.page.getByTestId("mt-people").locator("li", { hasText: "Test Employer" }).first(); await expect(emp).toBeVisible({ timeout: 15000 }); await emp.locator("input").check();
    await a.page.getByTestId("mt-waiting").setChecked(false); await a.page.getByTestId("mt-create").click(); await a.page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 });
    const id = a.page.url().split("/").pop()!; made.push(id);
    await join(a.page); await e.page.goto(`/meet/${id}`); await join(e.page);
    await expect(e.page.getByTestId("poll-bar")).toHaveCount(0); await expect(e.page.getByTestId("poll-start")).toHaveCount(0);

    // 1. a named poll: the host starts it; it appears for the employer by itself, in a thin bar, not a dialog over the video
    await launch(a.page, "E2E approve the plan?", ["Approve", "Wait"]);
    await expect(a.page.getByTestId("poll-anonymous")).toHaveCount(0);
    await expect(card(a.page).getByTestId("poll-summary")).toContainText("Named: the host can see who voted");
    await expect(e.page.getByTestId("poll-bar")).toContainText("E2E approve the plan?", { timeout: 20000 }); await expect(e.page.getByRole("dialog")).toHaveCount(0);
    await expect(e.page.getByTestId("tile-self")).toBeVisible();                                                    // the video is still there
    await e.page.getByTestId("poll-bar-open").click(); await expect(card(e.page)).toBeVisible();
    await expect(e.page.getByTestId("poll-start")).toHaveCount(0); await expect(e.page.getByTestId("poll-close")).toHaveCount(0);      // only the host starts and closes
    // one poll at a time: the form is gone while it is open, and the database refuses a second
    await expect(a.page.getByTestId("poll-start")).toHaveCount(0);
    expect((await rpc("admin", "meeting_poll_start", { p_meeting: id, p_question: "second?", p_options: ["a", "b"] })).body).toContain("MEETING_POLL_ALREADY_OPEN");
    // the employer votes by keyboard-reachable radio buttons; both screens show it at once
    await expect(e.page.getByTestId("poll-submit")).toBeDisabled(); await e.page.getByTestId("poll-choice-1").check(); await e.page.getByTestId("poll-submit").click();
    await expect(figure(e.page, 1)).toContainText("1 vote, 100%"); await expect(figure(a.page, 1)).toContainText("1 vote, 100%", { timeout: 20000 });
    // a change of mind moves the vote
    await e.page.getByTestId("poll-choice-2").check(); await expect(e.page.getByTestId("poll-submit")).toHaveText("Change my vote"); await e.page.getByTestId("poll-submit").click();
    await expect(figure(a.page, 1)).toContainText("0 votes, 0%", { timeout: 20000 }); await expect(figure(a.page, 2)).toContainText("1 vote, 100%"); await expect(figure(e.page, 2)).toContainText("1 vote, 100%");
    await a.page.getByTestId("poll-choice-1").check(); await a.page.getByTestId("poll-submit").click();
    for (const p of [a.page, e.page]) { await expect(figure(p, 1)).toContainText("1 vote, 50%", { timeout: 20000 }); await expect(figure(p, 2)).toContainText("1 vote, 50%"); await expect(card(p).getByTestId("poll-summary")).toContainText("2 people have voted"); }
    // who voted what: the host sees names, the employer sees none, and the database will not give them
    await expect(e.page.getByTestId("poll-voters-btn")).toHaveCount(0); await expect(e.page.getByTestId("polls-panel")).not.toContainText("Test Admin");
    await a.page.getByTestId("poll-voters-btn").click(); await expect(a.page.getByTestId("poll-voters")).toContainText("Test Employer: Wait"); await expect(a.page.getByTestId("poll-voters")).toContainText("Test Admin: Approve");
    expect((await rpc("employer", "meeting_poll_voters", { p_poll: (await a.page.locator("[data-testid=poll-card]").first().getAttribute("data-poll-id"))! })).body).toContain("MEETING_HOST_ONLY");
    for (const t of ["meeting_poll_ballots", "meeting_poll_salts"]) { const r = await get("employer", `${t}?select=*`); expect(r.status, t).toBeGreaterThanOrEqual(400); }
    // someone who is not in the meeting reads nothing and cannot vote
    const pollId = (await a.page.locator("[data-testid=poll-card]").first().getAttribute("data-poll-id"))!;
    expect((await get("candidate", `meeting_polls?meeting_id=eq.${id}&select=poll_id`)).json).toEqual([]); expect((await rpc("candidate", "meeting_poll_vote", { p_poll: pollId, p_choices: [1] })).body).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    // the host closes it: the employer sees it closed at once, votes are refused, the results stay as they were
    a.page.once("dialog", (d) => void d.accept()); await a.page.getByTestId("poll-close").click();
    await expect(card(e.page, "closed")).toBeVisible({ timeout: 20000 }); await expect(card(a.page, "closed")).toBeVisible();
    await expect(e.page.getByTestId("poll-submit")).toHaveCount(0); expect((await rpc("employer", "meeting_poll_vote", { p_poll: pollId, p_choices: [1] })).body).toContain("MEETING_POLL_CLOSED");
    await expect(figure(e.page, 1, "closed")).toContainText("1 vote, 50%"); await expect(card(e.page, "closed")).toContainText("(your vote)");

    // 2. an anonymous poll that allows several choices: the host sees only counts
    await launch(a.page, "E2E which days?", ["Mon", "Tue", "Wed"], { multiple: true, anonymous: true });
    await expect(card(a.page).getByTestId("poll-summary")).toContainText("Anonymous"); await expect(card(a.page).getByTestId("poll-voters-btn")).toHaveCount(0);
    await expect(e.page.getByTestId("poll-bar")).toBeVisible({ timeout: 20000 }).catch(() => {});                  // the panel is already open on the employer's screen
    await expect(card(e.page)).toContainText("E2E which days?", { timeout: 20000 }); await expect(card(e.page).getByTestId("poll-choice-1")).toHaveAttribute("type", "checkbox");
    await card(e.page).getByTestId("poll-choice-1").check(); await card(e.page).getByTestId("poll-choice-3").check(); await card(e.page).getByTestId("poll-submit").click();
    await expect(figure(a.page, 1)).toContainText("1 vote, 100%", { timeout: 20000 }); await expect(figure(a.page, 2)).toContainText("0 votes"); await expect(figure(a.page, 3)).toContainText("1 vote, 100%");
    const p2 = (await card(a.page).getAttribute("data-poll-id"))!;
    expect((await rpc("admin", "meeting_poll_voters", { p_poll: p2 })).body).toContain("MEETING_POLL_ANONYMOUS");
    expect((await rpc("admin", "meeting_poll_my_votes", { p_meeting: id })).json).toEqual([{ poll_id: pollId, choices: [1] }]);          // the host's own choices only, never anyone else's
    expect((await rpc("employer", "meeting_poll_my_votes", { p_meeting: id })).json.find((r: { poll_id: string }) => r.poll_id === p2).choices).toEqual([1, 3]);

    // 3. talk (so notes can be made), then the host ends the meeting: the open poll is closed with it
    const say = async (p: Page, t: string) => expect.poll(async () => p.evaluate((x) => (window as any).__say(x), t), { timeout: 20000 }).toBe(true);
    const lines: [Page, string][] = [[a.page, "Let us review the hiring plan for the spring."], [e.page, "We need two engineers and one designer by April."], [a.page, "Agreed, I will post the roles on Monday."], [e.page, "I will send you the job descriptions today."], [a.page, "Good. Budget approval is still open."], [e.page, "I will ask finance for an answer this week."]];
    for (const [p, t] of lines) { await say(p, t); await new Promise((r) => setTimeout(r, 400)); }
    await expect.poll(async () => ((await get("admin", `meeting_captions?meeting_id=eq.${id}&select=caption_id`)).json ?? []).length, { timeout: 20000 }).toBe(6);
    await a.page.getByTestId("ctl-end").click();
    for (const p of [a.page, e.page]) { await expect(p.getByTestId("ended-polls")).toBeVisible({ timeout: 30000 }); await expect(p.locator('[data-testid="poll-card"][data-status="closed"]')).toHaveCount(2); await expect(p.locator('[data-testid="poll-card"][data-status="open"]')).toHaveCount(0); }
    expect((await get("admin", `meeting_polls?meeting_id=eq.${id}&select=status,voters&order=seq`)).json).toEqual([{ status: "closed", voters: 2 }, { status: "closed", voters: 1 }]);
    expect((await rpc("employer", "meeting_poll_vote", { p_poll: p2, p_choices: [2] })).body).toMatch(/MEETING_POLL_CLOSED|MEETING_NOT_A_MEMBER_OR_ENDED/);
    await expect(e.page.getByTestId("ended-polls")).toContainText("E2E approve the plan?"); await expect(e.page.getByTestId("ended-polls")).toContainText("1 vote, 50%");
    // the system-written polls section is in the notes (the real AI service writes the rest), counts only
    await expect(a.page.getByTestId("notes")).toBeVisible({ timeout: 150000 });
    const notes = (await a.page.getByTestId("notes").innerText());
    expect(notes).toContain("Polls (2, recorded by the system)"); expect(notes).toContain("1. E2E approve the plan? (one choice, named, 2 people voted, final)"); expect(notes).toContain("   - Approve: 1 (50%)"); expect(notes).toContain("   - Wait: 1 (50%)");
    expect(notes).toContain("2. E2E which days? (several choices allowed, anonymous, 1 person voted, final)"); expect(notes).toContain("   - Mon: 1 (100%)"); expect(notes).toContain("   - Tue: 0 (0%)"); expect(notes.indexOf("In attendance")).toBeLessThan(notes.indexOf("Polls (2")); expect(notes.indexOf("Polls (2")).toBeLessThan(notes.indexOf("Summary"));
    expect(notes).not.toMatch(/Test Employer: Wait/);
    await expect(e.page.getByTestId("notes")).toContainText("Polls (2, recorded by the system)", { timeout: 30000 });
    // deleting the meeting deletes the polls with it
    expect((await rpc("admin", "meeting_delete", { p_meeting: id })).status).toBeLessThan(300); made.pop();
    expect((await get("admin", `meeting_polls?meeting_id=eq.${id}&select=poll_id`)).json).toEqual([]);
    await a.ctx.close(); await e.ctx.close();
  });

  test("a guest with no account sees the poll appear in their own live feed, votes, watches the counts move; the poll is anonymous by default; works on a phone sized screen", async ({ browser }) => {
    test.setTimeout(300000);
    const a = await person(browser, "admin"); const g = await person(browser, null, { width: 375, height: 760 });
    await a.page.goto("/meetings"); await expect(a.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("mt-kind").selectOption("open"); await a.page.getByTestId("mt-title").fill(`E2E polls guest ${stamp}`); await a.page.getByTestId("mt-create").click(); await a.page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 });
    const id = a.page.url().split("/").pop()!; made.push(id); await join(a.page);
    await a.page.getByTestId("ctl-people").click(); await a.page.getByTestId("guest-link-copy").click(); const link = await a.page.getByTestId("guest-link-url").inputValue();
    await g.page.goto(link); await expect(g.page.getByTestId("guest-join")).toBeVisible({ timeout: 20000 }); await g.page.getByTestId("guest-name").fill("Guest Gail"); await g.page.getByTestId("guest-continue").click();
    await expect(g.page.getByTestId("prejoin")).toBeVisible({ timeout: 30000 }); await g.page.getByTestId("meeting-join").click(); await expect(g.page.getByTestId("waiting-room")).toBeVisible({ timeout: 20000 });
    await expect(a.page.getByTestId("waiting-banner")).toContainText("Guest Gail", { timeout: 20000 }); await a.page.locator("[data-testid^='admit-']").first().click(); await expect(g.page.getByTestId("meeting-room")).toBeVisible({ timeout: 40000 });
    // the host starts a poll: in a meeting with guests it is anonymous unless the host unticks it
    await openPanel(a.page); await a.page.getByTestId("poll-start").click(); await expect(a.page.getByTestId("poll-anonymous")).toBeChecked(); await a.page.getByTestId("poll-anonymous").uncheck(); await a.page.getByTestId("poll-anonymous").check();
    await a.page.getByTestId("poll-question").fill("E2E coffee or tea?"); await a.page.getByTestId("poll-option-1").fill("Coffee"); await a.page.getByTestId("poll-option-2").fill("Tea"); await a.page.getByTestId("poll-launch").click(); await expect(card(a.page)).toBeVisible({ timeout: 20000 });
    // the guest's screen (phone sized): the bar appears by itself, then the poll, inside the screen
    await expect(g.page.getByTestId("poll-bar")).toContainText("E2E coffee or tea?", { timeout: 25000 }); await g.page.getByTestId("poll-bar-open").click(); await expect(card(g.page)).toBeVisible();
    const box = await card(g.page).boundingBox(); expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(376);
    await expect(card(g.page).getByTestId("poll-summary")).toContainText("Anonymous"); await expect(card(g.page).getByTestId("poll-voters-btn")).toHaveCount(0);
    await g.page.getByTestId("poll-choice-2").check(); await g.page.getByTestId("poll-submit").click(); await expect(figure(g.page, 2)).toContainText("1 vote, 100%");
    await expect(figure(a.page, 2)).toContainText("1 vote, 100%", { timeout: 20000 });
    // the host votes; the guest sees the counts move without doing anything (their own live feed works)
    await a.page.getByTestId("poll-choice-1").check(); await a.page.getByTestId("poll-submit").click();
    await expect(figure(g.page, 1)).toContainText("1 vote, 50%", { timeout: 20000 }); await expect(card(g.page).getByTestId("poll-summary")).toContainText("2 people have voted");
    expect((await rpc("admin", "meeting_poll_voters", { p_poll: (await card(a.page).getAttribute("data-poll-id"))! })).body).toContain("MEETING_POLL_ANONYMOUS");
    // the host closes it; the guest sees it final, and no way to vote
    a.page.once("dialog", (d) => void d.accept()); await a.page.getByTestId("poll-close").click();
    await expect(card(g.page, "closed")).toBeVisible({ timeout: 20000 }); await expect(g.page.getByTestId("poll-submit")).toHaveCount(0); await expect(figure(g.page, 1, "closed")).toContainText("1 vote, 50%");
    // the guest can use the keyboard: the polls button is a real button in the tab order
    await g.page.getByTestId("ctl-polls").focus(); await expect(g.page.getByTestId("ctl-polls")).toBeFocused();
    await a.ctx.close(); await g.ctx.close();
  });

  test("at the database's door a real guest pass: nothing while waiting, counts and a vote once let in, no ballots, no host powers, no votes after the meeting ends", async () => {
    test.setTimeout(120000);
    const id = (await rpc("admin", "meeting_create_open", { p_title: `E2E polls api ${stamp}`, p_waiting_room: true })).json as string; made.push(id);
    expect((await rpc("admin", "meeting_request_entry", { p_meeting: id })).status).toBeLessThan(300);
    const pollId = (await rpc("admin", "meeting_poll_start", { p_meeting: id, p_question: "E2E api poll?", p_options: ["Yes", "No"], p_multiple: false })).json as string; expect(pollId).toMatch(/^[0-9a-f-]{36}$/);
    const tok = (await rpc("admin", "meeting_link_get", { p_meeting: id })).json[0].token as string;
    const j = await guestFn({ action: "join", meeting_id: id, token: tok, name: "Api Guest" }); expect(j.status).toBe(200); const pass = j.json.access_token as string, gid = j.json.guest_id as string;
    const call = async (fn: string, args: Record<string, unknown>) => { const r = await asGuest(pass, `/rest/v1/rpc/${fn}`, { method: "POST", body: JSON.stringify(args) }); return { status: r.status, body: await r.text() }; };
    expect(await (await asGuest(pass, `/rest/v1/meeting_polls?select=poll_id`)).json()).toEqual([]);              // waiting: nothing
    expect((await call("meeting_poll_vote", { p_poll: pollId, p_choices: [1] })).body).toContain("MEETING_NOT_A_MEMBER_OR_ENDED");
    expect((await rpc("admin", "meeting_admit", { p_meeting: id, p_user: gid })).status).toBeLessThan(300);
    const rows = await (await asGuest(pass, `/rest/v1/meeting_polls?select=poll_id,question,options,counts,voters,anonymous,status`)).json(); expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ question: "E2E api poll?", counts: [0, 0], voters: 0, anonymous: true, status: "open" });
    expect((await call("meeting_poll_vote", { p_poll: pollId, p_choices: [2] })).status).toBeLessThan(300);
    expect((await call("meeting_poll_vote", { p_poll: pollId, p_choices: [1, 2] })).body).toContain("MEETING_POLL_CHOICE_INVALID");
    expect((await (await asGuest(pass, `/rest/v1/meeting_polls?select=counts,voters`)).json())[0]).toEqual({ counts: [0, 1], voters: 1 });
    expect((await call("meeting_poll_my_votes", { p_meeting: id })).body).toContain('"choices":[2]');
    for (const t of ["meeting_poll_ballots", "meeting_poll_salts"]) expect((await asGuest(pass, `/rest/v1/${t}?select=*&limit=1`)).status, t).toBeGreaterThanOrEqual(400);
    for (const [fn, args] of [["meeting_poll_start", { p_meeting: id, p_question: "x", p_options: ["a", "b"] }], ["meeting_poll_close", { p_poll: pollId }], ["meeting_poll_voters", { p_poll: pollId }]] as const) expect((await call(fn, { ...args })).status, fn).toBeGreaterThanOrEqual(400);
    expect((await asGuest(pass, `/rest/v1/meeting_polls?poll_id=eq.${pollId}`, { method: "PATCH", body: JSON.stringify({ counts: [99, 99] }) })).status).toBeGreaterThanOrEqual(400);
    expect((await get("admin", `meeting_polls?poll_id=eq.${pollId}&select=counts`)).json).toEqual([{ counts: [0, 1] }]);
    expect((await rpc("admin", "meeting_end", { p_meeting: id })).status).toBeLessThan(300);
    expect((await call("meeting_poll_vote", { p_poll: pollId, p_choices: [1] })).body).toMatch(/MEETING_NOT_A_MEMBER_OR_ENDED|MEETING_POLL_CLOSED/);
    expect((await get("admin", `meeting_polls?poll_id=eq.${pollId}&select=status,counts`)).json).toEqual([{ status: "closed", counts: [0, 1] }]);
  });
});

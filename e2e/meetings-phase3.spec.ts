/**
 * Meetings, phase 3, in real browsers (fake camera and microphone; a stand-in for the browser's speech recogniser, which cannot reach its service from a build machine): captions and the transcript are off
 * until the host turns them on; each person's words are written under their own name; a person can opt out; only the host makes notes (the real AI service) or deletes the transcript; the transcript is
 * readable after the meeting. Every meeting a test creates is ended and deleted again.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
const token = (who: string) => {
  const state = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8"));
  for (const o of state.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string;
  throw new Error(`no ${who} session`);
};
const uid = (who: string) => JSON.parse(Buffer.from(token(who).split(".")[1], "base64url").toString()).sub as string;
const rpc = async (who: string, fn: string, args: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" }, body: JSON.stringify(args) }); return { status: r.status, body: await r.text() }; };
const get = async (who: string, path: string) => (await fetch(`${SUPABASE}/rest/v1/${path}`, { headers: { apikey: ANON, Authorization: `Bearer ${token(who)}` } })).json();

const made: string[] = [];
test.afterEach(async () => { while (made.length) { const id = made.pop()!; await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id }); } });

/** a stand-in recogniser: each one made is kept, and the test can make it "hear" something */
const FAKE = () => {
  const w = window as any; w.__sr = [];
  w.SpeechRecognition = class {
    lang = ""; continuous = false; interimResults = false; onresult: any = null; onerror: any = null; onend: any = null; running = false;
    constructor() { w.__sr.push(this); }
    start() { this.running = true; } stop() { this.running = false; } abort() { this.running = false; }
  };
  w.__say = (text: string, final = true) => { const r = [...w.__sr].reverse().find((x: any) => x.running); if (!r) return false; r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: final })] }); return true; };
  w.__listening = () => w.__sr.some((x: any) => x.running);
};
async function person(browser: Browser, who: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: `e2e/.auth/${who}.json`, permissions: ["camera", "microphone"], acceptDownloads: true });
  const page = await ctx.newPage(); await page.addInitScript(FAKE); return { ctx, page };
}
async function startMeeting(page: Page, title: string) {
  await page.goto("/meetings");
  await expect(page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("mt-kind").selectOption("admin_employer"); await page.getByTestId("mt-title").fill(title); await page.getByTestId("mt-email").uncheck();
  const employer = page.getByTestId("mt-people").locator("li", { hasText: "Test Employer" }).first(); await expect(employer).toBeVisible({ timeout: 15000 }); await employer.locator("input").check();
  await page.getByTestId("mt-waiting").setChecked(false);
  await page.getByTestId("mt-create").click(); await page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 });
  const id = page.url().split("/").pop()!; made.push(id); return id;
}
const join = async (page: Page) => { await page.getByTestId("meeting-join").click(); await expect(page.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 }); };
async function twoInACall(browser: Browser, title: string) {
  const a = await person(browser, "admin"), e = await person(browser, "employer");
  const id = await startMeeting(a.page, title); await join(a.page);
  await e.page.goto(`/meet/${id}`); await join(e.page);
  await expect(a.page.locator("[data-connection]:not([data-connection='self'])").first()).toHaveAttribute("data-connection", "connected", { timeout: 45000 });
  return { a, e, id };
}
const say = async (p: Page, text: string) => expect.poll(async () => p.evaluate((t) => (window as any).__say(t), text), { timeout: 15000 }).toBe(true);
const captions = (id: string) => get("admin", `meeting_captions?meeting_id=eq.${id}&select=speaker_id,body&order=caption_id`);

test.describe("meetings, phase 3", () => {
  test("off by default; the host turns it on; everyone is told; each person's words are kept under their own name; opting out and muting stop it", async ({ browser }) => {
    test.setTimeout(240000);
    const { a, e, id } = await twoInACall(browser, "E2E transcript");
    // off: no banner, nobody listens, the database refuses a phrase, and only the host has the switch
    await expect(a.page.getByTestId("transcript-banner")).toHaveCount(0); await expect(e.page.getByTestId("transcript-banner")).toHaveCount(0);
    expect(await e.page.evaluate(() => (window as any).__listening())).toBe(false);
    expect((await rpc("employer", "meeting_add_caption", { p_meeting: id, p_text: "sneaky" })).body).toContain("MEETING_TRANSCRIPT_OFF");
    expect((await rpc("employer", "meeting_set_transcription", { p_meeting: id, p_on: true })).body).toContain("MEETING_HOST_ONLY");
    await e.page.getByTestId("ctl-people").click(); await expect(e.page.getByTestId("transcript-toggle")).toHaveCount(0);
    // the host turns it on
    await a.page.getByTestId("ctl-people").click(); await a.page.getByTestId("transcript-toggle").click();
    for (const p of [a.page, e.page]) { await expect(p.getByTestId("transcript-banner")).toHaveAttribute("data-active", "true", { timeout: 20000 }); await expect(p.getByText("Captions and a transcript are on")).toBeVisible(); }
    await expect.poll(async () => e.page.evaluate(() => (window as any).__listening()), { timeout: 15000 }).toBe(true);
    // words are kept under the speaker's own name and shown to the other side as captions
    await say(e.page, "hello from the employer");
    await expect(a.page.getByTestId("captions-overlay")).toContainText("hello from the employer", { timeout: 20000 });
    await say(a.page, "thank you for joining");
    await expect(e.page.getByTestId("captions-overlay")).toContainText("thank you for joining", { timeout: 20000 });
    const rows = await captions(id);
    expect(rows).toEqual([{ speaker_id: uid("employer"), body: "hello from the employer" }, { speaker_id: uid("admin"), body: "thank you for joining" }]);
    await a.page.getByTestId("ctl-transcript").click(); await expect(a.page.getByTestId("transcript-list")).toContainText("Test Employer");
    // muting stops listening; unmuting starts it again
    await e.page.getByTestId("ctl-mic").click();
    await expect.poll(async () => e.page.evaluate(() => (window as any).__listening()), { timeout: 15000 }).toBe(false);
    await e.page.getByTestId("ctl-mic").click();
    await expect.poll(async () => e.page.evaluate(() => (window as any).__listening()), { timeout: 15000 }).toBe(true);
    // the employer opts out: nothing more of theirs is kept, and the host's still is
    await e.page.getByTestId("consent-optout").click();
    await expect.poll(async () => e.page.evaluate(() => (window as any).__listening()), { timeout: 15000 }).toBe(false);
    expect((await rpc("employer", "meeting_add_caption", { p_meeting: id, p_text: "should not be kept" })).body).toContain("MEETING_TRANSCRIPT_OFF");
    await say(a.page, "the host carries on");
    await expect.poll(async () => (await captions(id)).length, { timeout: 15000 }).toBe(3);
    // the host turns it off: banner goes, listening stops
    await a.page.getByTestId("ctl-people").click(); await a.page.getByTestId("transcript-toggle").click();
    await expect(a.page.getByTestId("transcript-banner")).toHaveCount(0, { timeout: 20000 });
    await expect(e.page.getByTestId("transcript-banner")).toHaveCount(0, { timeout: 20000 });
    expect(await a.page.evaluate(() => (window as any).__listening())).toBe(false);
    await a.ctx.close(); await e.ctx.close();
  });

  test("after the meeting: the transcript is readable by those who were in it and not by others; the host makes notes (the real AI service) and deletes it all", async ({ browser }) => {
    test.setTimeout(240000);
    const { a, e, id } = await twoInACall(browser, "E2E notes");
    await a.page.getByTestId("ctl-people").click(); await a.page.getByTestId("transcript-toggle").click();
    await expect(e.page.getByTestId("transcript-banner")).toHaveAttribute("data-active", "true", { timeout: 20000 });
    const talk: [Page, string][] = [[a.page, "Let us review the hiring plan for the spring."], [e.page, "We need two engineers and one designer by April."], [a.page, "Agreed, I will post the roles on Monday."], [e.page, "I will send you the job descriptions today."], [a.page, "Good. Budget approval is still open."], [e.page, "I will ask finance for an answer by Friday."]];
    for (const [p, t] of talk) { await say(p, t); await new Promise((r) => setTimeout(r, 400)); }
    await expect.poll(async () => (await captions(id)).length, { timeout: 20000 }).toBe(6);
    // notes cannot be made by the guest
    expect((await (await fetch(`${SUPABASE}/functions/v1/meeting-notes`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token("employer")}`, "Content-Type": "application/json" }, body: JSON.stringify({ meeting_id: id }) })).status)).toBe(404);
    await a.page.getByTestId("ctl-end").click();
    await expect(a.page.getByTestId("ended-transcript")).toBeVisible({ timeout: 20000 });
    await expect(a.page.getByTestId("transcript-list")).toContainText("hiring plan");
    await expect(e.page.getByTestId("ended-transcript")).toBeVisible({ timeout: 30000 });
    await expect(e.page.getByTestId("notes-make")).toHaveCount(0); await expect(e.page.getByTestId("transcript-delete")).toHaveCount(0);   // only the host
    // a person who was not in it cannot read a word
    expect(await get("candidate", `meeting_captions?meeting_id=eq.${id}&select=body`)).toEqual([]);
    // download
    const [dl] = await Promise.all([a.page.waitForEvent("download"), a.page.getByTestId("transcript-download").click()]);
    const txt = readFileSync(await dl.path()!, "utf8"); expect(txt).toContain("TRANSCRIPT"); expect(txt).toContain("Test Employer: We need two engineers");
    // notes from the real service
    await a.page.getByTestId("notes-make").click();
    await expect(a.page.getByTestId("notes")).toBeVisible({ timeout: 90000 });
    await expect(a.page.getByTestId("notes")).toContainText(/Summary/i); await expect(a.page.getByTestId("notes")).toContainText(/Action items/i);
    await expect(e.page.getByTestId("notes")).toBeVisible({ timeout: 30000 });
    // too soon to make them again
    expect((await (await fetch(`${SUPABASE}/functions/v1/meeting-notes`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token("admin")}`, "Content-Type": "application/json" }, body: JSON.stringify({ meeting_id: id }) })).status)).toBe(429);
    // the host deletes it all
    a.page.once("dialog", (d) => void d.accept());
    await a.page.getByTestId("transcript-delete").click();
    await expect.poll(async () => (await captions(id)).length, { timeout: 15000 }).toBe(0);
    expect(await get("admin", `meeting_notes?meeting_id=eq.${id}&select=body`)).toEqual([]);
    await a.ctx.close(); await e.ctx.close();
  });
});

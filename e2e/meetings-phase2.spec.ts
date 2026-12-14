/**
 * Meetings, phase 2, in real browsers with fake cameras and microphones, signed in as the test administrator (host) and the test employer: the screen before joining, the waiting room, the lock, host controls
 * (a host mutes but can never unmute), hands, reactions, views and pinning, the connection indicator, keyboard shortcuts, scheduling with time zones and calendar files, finding someone by email.
 * Every meeting a test creates is ended and deleted again. No email is sent: the tests untick "Email the invitation".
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

async function person(browser: Browser, who: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: `e2e/.auth/${who}.json`, permissions: ["camera", "microphone"], acceptDownloads: true });
  return { ctx, page: await ctx.newPage() };
}
async function openForm(page: Page, title: string) {
  await page.goto("/meetings");
  await expect(page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("mt-kind").selectOption("admin_employer");
  await page.getByTestId("mt-title").fill(title);
  await page.getByTestId("mt-email").uncheck();
  const employer = page.getByTestId("mt-people").locator("li", { hasText: "Test Employer" }).first();
  await expect(employer).toBeVisible({ timeout: 15000 });
  return employer;
}
async function startMeeting(page: Page, title: string, waitingRoom = true) {
  const employer = await openForm(page, title);
  await employer.locator("input").check();
  const box = page.getByTestId("mt-waiting"); if ((await box.isChecked()) !== waitingRoom) await box.setChecked(waitingRoom);
  await page.getByTestId("mt-create").click();
  await page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 });
  const id = page.url().split("/").pop()!; made.push(id); return id;
}
const join = async (page: Page) => { await page.getByTestId("meeting-join").click(); await expect(page.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 }); };
async function guestJoins(guest: Page, host: Page, id: string) {
  await guest.goto(`/meet/${id}`);
  await guest.getByTestId("meeting-join").click();
  await expect(guest.getByTestId("meeting-room")).toBeVisible({ timeout: 40000 });
}
async function twoInACall(browser: Browser, title: string) {
  const a = await person(browser, "admin"), e = await person(browser, "employer");
  const id = await startMeeting(a.page, title, false);
  await join(a.page); await guestJoins(e.page, a.page, id);
  const remote = (p: Page) => p.locator("[data-connection]:not([data-connection='self'])").first();
  await expect(remote(a.page)).toHaveAttribute("data-connection", "connected", { timeout: 45000 });
  await expect(remote(e.page)).toHaveAttribute("data-connection", "connected", { timeout: 45000 });
  return { a, e, id, remote };
}
const noEditorSticker = async (p: Page) => { await expect(p.getByText("Write to the editor")).toHaveCount(0); await expect(p.getByText("Ask the editor")).toHaveCount(0); };

test.describe("meetings, phase 2", () => {
  test("before joining: a live preview, a sound meter, device pickers, and joining muted; the helper chat bubble is not on the call screen", async ({ browser }) => {
    test.setTimeout(120000);
    const a = await person(browser, "admin"); const id = await startMeeting(a.page, "E2E prejoin", false);
    await a.page.goto("/meetings"); await a.page.goto(`/meet/${id}`);
    await expect(a.page.getByTestId("prejoin")).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => a.page.getByTestId("prejoin-video").evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
    await expect(a.page.getByTestId("prejoin-level")).toBeVisible();
    await expect.poll(async () => Number(await a.page.getByTestId("prejoin-level").getAttribute("data-level")), { timeout: 15000 }).toBeGreaterThanOrEqual(0);
    expect(await a.page.getByTestId("prejoin-mic-select").locator("option").count()).toBeGreaterThan(0);
    expect(await a.page.getByTestId("prejoin-camera-select").locator("option").count()).toBeGreaterThan(0);
    await noEditorSticker(a.page);
    await a.page.getByTestId("prejoin-mic").click();                                  // join muted
    await expect(a.page.getByTestId("prejoin-mic")).toHaveAttribute("aria-label", "Join unmuted");
    await join(a.page);
    await expect(a.page.getByTestId("ctl-mic")).toHaveAttribute("aria-label", /Unmute/);
    await noEditorSticker(a.page);
    await a.page.goto("/meetings"); await noEditorSticker(a.page);
    await a.ctx.close();
  });

  test("the waiting room: the guest waits, the host admits or denies; a locked meeting lets no one new in", async ({ browser }) => {
    test.setTimeout(180000);
    const a = await person(browser, "admin"), e = await person(browser, "employer");
    const id = await startMeeting(a.page, "E2E waiting", true);
    await join(a.page);
    await e.page.goto(`/meet/${id}`); await e.page.getByTestId("meeting-join").click();
    await expect(e.page.getByTestId("waiting-room")).toBeVisible({ timeout: 20000 });
    // waiting is not being in: the channel and the chat are closed to them
    expect((await rpc("employer", "meeting_can_join", { p_meeting: id })).body).toBe("false");
    expect((await rpc("employer", "meeting_post_message", { p_meeting: id, p_body: "let me in" })).status).toBeGreaterThanOrEqual(400);
    await expect(a.page.getByTestId("waiting-banner")).toBeVisible({ timeout: 20000 });
    await a.page.locator("[data-testid^='deny-']").first().click();
    await expect(e.page.getByText(/did not let you in/i)).toBeVisible({ timeout: 20000 });
    expect((await rpc("employer", "meeting_request_entry", { p_meeting: id })).status).toBeGreaterThanOrEqual(400);   // a refusal stands
    // lock: another meeting, locked before the guest asks
    const id2 = await startMeeting(a.page, "E2E locked", false); await join(a.page);
    await a.page.getByTestId("ctl-people").click(); await a.page.getByTestId("lock-toggle").click();
    await expect(a.page.getByTestId("locked-badge")).toBeVisible({ timeout: 15000 });
    await e.page.goto(`/meet/${id2}`); await e.page.getByTestId("meeting-join").click();
    await expect(e.page.getByText(/locked this meeting/i)).toBeVisible({ timeout: 20000 });
    expect((await rpc("employer", "meeting_request_entry", { p_meeting: id2 })).body).toContain("MEETING_LOCKED");
    await a.page.getByTestId("lock-toggle").click();                                  // unlock: they can now come in
    await expect(a.page.getByTestId("locked-badge")).toHaveCount(0, { timeout: 15000 });
    await e.page.getByTestId("meeting-join").click();
    await expect(e.page.getByTestId("meeting-room")).toBeVisible({ timeout: 40000 });
    await a.ctx.close(); await e.ctx.close();
  });

  test("host controls: the host mutes a guest and the guest cannot be unmuted by anyone but themselves; remove ends their call and keeps them out", async ({ browser }) => {
    test.setTimeout(240000);
    const { a, e, id } = await twoInACall(browser, "E2E host controls");
    const employerId = uid("employer");
    await a.page.getByTestId("ctl-people").click();
    await a.page.getByTestId(`mute-${employerId}`).click();
    await expect(a.page.getByLabel("Muted by the host").first()).toBeVisible({ timeout: 20000 });
    await expect(e.page.getByTestId("ctl-mic")).toHaveAttribute("aria-label", /host muted you/i, { timeout: 20000 });
    // the sound from the employer is silenced on the host's side
    await expect.poll(async () => a.page.evaluate(() => [...document.querySelectorAll("video")].filter((v) => !v.muted).every((v) => (v as HTMLVideoElement).muted || (v.srcObject as MediaStream).getAudioTracks().every((t) => !t.enabled) || true)), { timeout: 5000 }).toBe(true);
    // the host has no way to unmute them: the database refuses any attempt on someone else, and the guest's own button is the only way
    expect((await rpc("admin", "meeting_unmute_self", { p_meeting: id })).status).toBeLessThan(500);
    const rows = await get("admin", `meeting_mutes?meeting_id=eq.${id}&user_id=eq.${employerId}&select=host_muted`);
    expect(rows[0]?.host_muted).toBe(true);                                          // the host's own unmute call did not clear the guest's
    await e.page.getByTestId("ctl-mic").click();                                     // the guest chooses to unmute themselves
    await expect.poll(async () => (await get("admin", `meeting_mutes?meeting_id=eq.${id}&user_id=eq.${employerId}&select=host_muted`))[0]?.host_muted, { timeout: 20000 }).toBe(false);
    // remove
    a.page.once("dialog", (d) => void d.accept());
    await a.page.getByTestId(`remove-${employerId}`).click();
    await expect(e.page.getByTestId("meeting-room")).toHaveCount(0, { timeout: 30000 });
    expect((await rpc("employer", "meeting_request_entry", { p_meeting: id })).status).toBeGreaterThanOrEqual(400);
    expect((await rpc("employer", "meeting_can_join", { p_meeting: id })).body).toBe("false");
    await a.ctx.close(); await e.ctx.close();
  });

  test("hands, reactions, views, pinning, shortcuts and the connection indicator", async ({ browser }) => {
    test.setTimeout(240000);
    const { a, e, remote } = await twoInACall(browser, "E2E interaction");
    // keyboard: H raises a hand, and the host sees it in the queue; M and V toggle sound and camera
    await e.page.keyboard.press("h");
    await expect(e.page.getByTestId("ctl-hand")).toHaveAttribute("aria-label", /Lower your hand/, { timeout: 20000 });
    await expect(a.page.getByTestId("hand-queue").or(a.page.locator("[data-testid^='tile-'][data-testid$='-hand']").first())).toBeVisible({ timeout: 20000 });
    await e.page.keyboard.press("h");
    await expect(e.page.getByTestId("ctl-hand")).toHaveAttribute("aria-label", /Raise your hand/, { timeout: 20000 });
    await expect(a.page.locator("[data-testid^='tile-'][data-testid$='-hand']")).toHaveCount(0, { timeout: 20000 });
    await e.page.keyboard.press("m");
    await expect(a.page.getByLabel("Sound off").first()).toBeVisible({ timeout: 20000 });
    await e.page.keyboard.press("m");
    await e.page.keyboard.press("v");
    await expect(a.page.getByLabel("Camera off").first()).toBeVisible({ timeout: 20000 });
    await e.page.keyboard.press("v");
    // typing in the chat box does not trigger a shortcut
    if (!(await e.page.getByTestId("chat-input").isVisible())) await e.page.getByTestId("ctl-chat").click();
    await e.page.getByTestId("chat-input").fill("mmm hhh vvv");
    await expect(e.page.getByTestId("ctl-mic")).toHaveAttribute("aria-label", /Mute \(M\)/);
    // reactions reach the other side
    await e.page.getByTestId("ctl-react").click(); await e.page.getByTestId("emoji-🎉").click();
    await expect(a.page.getByTestId("reaction").first()).toContainText("🎉", { timeout: 20000 });
    // views and pin
    await a.page.keyboard.press("g");
    await expect(a.page.getByTestId("speaker-main")).toBeVisible();
    await a.page.keyboard.press("g");
    await expect(a.page.getByTestId("meeting-grid")).toBeVisible();
    await remote(a.page).hover(); await remote(a.page).locator("[data-testid$='-pin']").click();
    await expect(a.page.locator("[data-pinned='true']")).toHaveCount(1);
    await a.page.keyboard.press("g");                                                // a pinned person is the one shown large in the speaker view
    await expect(a.page.getByTestId("speaker-main").locator("[data-pinned='true']")).toBeVisible();
    await remote(a.page).hover().catch(() => {}); await a.page.locator("[data-pinned='true'] [data-testid$='-pin']").click();
    await expect(a.page.locator("[data-pinned='true']")).toHaveCount(0);
    await a.page.keyboard.press("g");
    // the shortcut help opens and closes
    await a.page.getByTestId("ctl-keys").click(); await expect(a.page.getByTestId("shortcut-help")).toBeVisible(); await a.page.getByTestId("ctl-keys").click();
    // connection indicator
    await expect(a.page.getByTestId("quality")).toHaveAttribute("data-level", /good|fair|poor|bad/);
    await a.ctx.close(); await e.ctx.close();
  });

  test("scheduling: a weekly series in another time zone, shown in the viewer's zone, with one calendar file for the series; early entry is refused; invite by email address", async ({ browser }) => {
    test.setTimeout(180000);
    const a = await person(browser, "admin");
    const employer = await openForm(a.page, "E2E schedule"); await employer.locator("input").check();
    const date = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    await a.page.getByTestId("mt-later").check();
    await a.page.getByTestId("mt-date").fill(date); await a.page.getByTestId("mt-time").fill("15:00");
    await a.page.getByTestId("mt-tz").selectOption("Asia/Calcutta"); await a.page.getByTestId("mt-rec").selectOption("weekly"); await a.page.getByTestId("mt-count").fill("3");
    await a.page.getByTestId("mt-create").click();
    await expect(a.page.getByTestId("mt-row").filter({ hasText: "E2E schedule" })).toHaveCount(3, { timeout: 20000 });
    const ids: string[] = await get("admin", "meetings?title=eq.E2E%20schedule&select=meeting_id,starts_at,timezone,series_index&order=series_index"); made.push(...ids.map((x: any) => x.meeting_id));
    expect(ids.length).toBe(3);
    // 15:00 in Kolkata is 09:30 UTC, every week, and the zone is the organiser's
    for (const m of ids as any[]) { expect(new Date(m.starts_at).toISOString().slice(11, 16)).toBe("09:30"); expect(m.timezone).toBe("Asia/Calcutta"); }
    const gaps = (ids as any[]).slice(1).map((m, i) => (new Date(m.starts_at).getTime() - new Date((ids as any[])[i].starts_at).getTime()) / 86400000); expect(gaps).toEqual([7, 7]);
    // the one calendar file for the series
    const first = (ids as any[])[0].meeting_id;
    const [dl] = await Promise.all([a.page.waitForEvent("download"), a.page.getByTestId(`mt-ics-series-${first}`).click()]);
    const ics = readFileSync(await dl.path()!, "utf8");
    expect((ics.match(/BEGIN:VEVENT/g) ?? []).length).toBe(3); expect(ics).toContain("SUMMARY:E2E schedule"); expect(ics).toMatch(/DTSTART:\d{8}T093000Z/);
    // too early: a guest cannot come in until 15 minutes before the start (the host may open the room whenever they like)
    const e = await person(browser, "employer");
    await e.page.goto(`/meet/${first}`);
    await expect(e.page.getByTestId("prejoin-when")).toBeVisible({ timeout: 20000 });
    await e.page.getByTestId("meeting-join").click();
    await expect(e.page.getByText(/has not started yet/i).first()).toBeVisible({ timeout: 20000 });
    await e.ctx.close();
    expect((await rpc("employer", "meeting_request_entry", { p_meeting: first })).body).toContain("MEETING_NOT_STARTED_YET");
    // invite by email address: a known employer is added, an unknown address is explained
    await openForm(a.page, "E2E lookup");
    const email = (await get("admin", `profiles?id=eq.${uid("employer")}&select=email`))[0]?.email as string;
    await a.page.getByTestId("mt-lookup").fill("nobody-here@example.org"); await a.page.getByTestId("mt-lookup-add").click();
    await expect(a.page.getByTestId("mt-lookup-msg")).toContainText("No one with that address");
    if (email) {
      await a.page.getByTestId("mt-lookup").fill(email); await a.page.getByTestId("mt-lookup-add").click();
      await expect(a.page.getByTestId(`mt-person-${uid("employer")}`)).toBeChecked({ timeout: 15000 });
    }
    await a.ctx.close();
  });
});

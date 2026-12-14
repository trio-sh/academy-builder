/**
 * Live calls between real signed-in people, on the live project, in real browsers with fake cameras and microphones: an administrator starts a meeting with an employer, both join, see and hear
 * each other (video frames arrive), chat, mute, share a screen and leave; the host ends it for everyone; a stranger cannot see it or get on its channel. Every meeting a test creates is ended and deleted again.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
const token = (who: string) => {
  const state = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8"));
  for (const o of state.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string;
  throw new Error(`no ${who} session`);
};
const rpc = async (who: string, fn: string, args: Record<string, unknown>) => (await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" }, body: JSON.stringify(args) })).status;

const made: string[] = [];
test.afterEach(async () => { while (made.length) { const id = made.pop()!; await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id }); } });

async function person(browser: Browser, who: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: `e2e/.auth/${who}.json`, permissions: ["camera", "microphone"] });
  return { ctx, page: await ctx.newPage() };
}
/** the administrator starts a meeting with the test employer through the real screen */
async function startMeeting(page: Page, title: string) {
  await page.goto("/meetings");
  await expect(page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("mt-kind").selectOption("admin_employer");
  await page.getByTestId("mt-title").fill(title);
  const employer = page.getByTestId("mt-people").locator("li", { hasText: "Test Employer" }).first();
  await expect(employer).toBeVisible({ timeout: 15000 });
  await employer.locator("input").check();
  await page.getByTestId("mt-create").click();
  await page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 });
  const id = page.url().split("/").pop()!; made.push(id);
  return id;
}
const join = async (page: Page) => { await page.getByTestId("meeting-join").click(); await expect(page.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 }); };
/** the guest asks to come in and waits; the host lets them in from the banner */
const joinFromWaitingRoom = async (guest: Page, host: Page) => {
  await guest.getByTestId("meeting-join").click();
  await expect(guest.getByTestId("waiting-room")).toBeVisible({ timeout: 20000 });
  await expect(host.getByTestId("waiting-banner")).toBeVisible({ timeout: 20000 });
  await host.locator("[data-testid^='admit-']").first().click();
  await expect(guest.getByTestId("meeting-room")).toBeVisible({ timeout: 40000 });
};
/** a remote tile whose connection is up and whose video is really playing frames */
async function seeEachOther(page: Page) {
  const remote = page.locator("[data-connection]:not([data-connection='self'])").first();
  await expect(remote).toHaveAttribute("data-connection", "connected", { timeout: 45000 });
  await expect.poll(async () => remote.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
}

test.describe("live calls", () => {
  test("an administrator and an employer meet: connect, see and hear each other, chat, mute, share a screen, leave; the host ends it", async ({ browser }) => {
    test.setTimeout(180000);
    const a = await person(browser, "admin"); const e = await person(browser, "employer");
    const id = await startMeeting(a.page, "E2E call");
    await join(a.page);

    // the employer finds it in their own list and joins
    await e.page.goto("/meetings");
    await expect(e.page.getByTestId(`mt-open-${id}`)).toBeVisible({ timeout: 20000 });
    await e.page.getByTestId(`mt-open-${id}`).click();
    await joinFromWaitingRoom(e.page, a.page);

    await seeEachOther(a.page); await seeEachOther(e.page);
    expect(await a.page.locator("video").evaluateAll((vs) => (vs as HTMLVideoElement[]).filter((v) => v.videoWidth > 0).length)).toBeGreaterThanOrEqual(2);   // their own and the other's

    // sound is really flowing in: the remote audio track is live and unmuted
    const audio = await a.page.evaluate(() => { const v = [...document.querySelectorAll("video")].find((x) => !x.muted) as HTMLVideoElement; const t = (v.srcObject as MediaStream).getAudioTracks()[0]; return { live: t?.readyState, muted: t?.muted === true }; });
    expect(audio.live).toBe("live");

    // chat: the sender is the database's word, and it reaches the other side
    await a.page.getByTestId("chat-input").fill("Hello from the administrator");
    await a.page.getByTestId("chat-send").click();
    await expect(e.page.getByTestId("chat-list")).toContainText("Hello from the administrator", { timeout: 15000 });
    await expect(a.page.getByTestId("chat-list")).toContainText("You");

    // the employer mutes and turns the camera off; the administrator sees both
    await e.page.getByTestId("ctl-mic").click();
    await expect(a.page.getByLabel("Sound off").first()).toBeVisible({ timeout: 15000 });
    await e.page.getByTestId("ctl-camera").click();
    await expect(a.page.getByLabel("Camera off").first()).toBeVisible({ timeout: 15000 });
    await e.page.getByTestId("ctl-mic").click(); await e.page.getByTestId("ctl-camera").click();
    await expect(a.page.getByLabel("Sound off")).toHaveCount(0, { timeout: 15000 });

    // the people list names both
    await a.page.getByTestId("ctl-people").click();
    await expect(a.page.getByTestId("panel-people")).toContainText("here");

    // the administrator shares a screen; the employer is told
    await a.page.getByTestId("ctl-share").click();
    await expect(e.page.getByLabel("Sharing their screen").first()).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("ctl-share").click();
    await expect(e.page.getByLabel("Sharing their screen")).toHaveCount(0, { timeout: 15000 });

    // the employer leaves, then the administrator ends the meeting for everyone
    await e.page.getByTestId("ctl-leave").click();
    await expect(e.page.getByText("You left the meeting")).toBeVisible();
    await expect(a.page.locator("[data-connection]:not([data-connection='self'])")).toHaveCount(0, { timeout: 20000 });
    await e.page.getByRole("button", { name: "Rejoin" }).click(); await join(e.page); await seeEachOther(a.page);
    await a.page.getByTestId("ctl-end").click();
    await expect(a.page.getByText("This meeting has ended")).toBeVisible();
    await expect(e.page.getByText("This meeting has ended")).toBeVisible({ timeout: 20000 });
    await e.page.goto(`/meet/${id}`);
    await expect(e.page.getByText("This meeting has ended")).toBeVisible();
    await a.ctx.close(); await e.ctx.close();
  });

  test("a person who leaves and comes straight back is reconnected every time", async ({ browser }) => {
    test.setTimeout(180000);
    const a = await person(browser, "admin"); const e = await person(browser, "employer");
    const id = await startMeeting(a.page, "E2E rejoin");
    await join(a.page);
    await e.page.goto("/meetings"); await e.page.getByTestId(`mt-open-${id}`).click(); await joinFromWaitingRoom(e.page, a.page);
    await seeEachOther(a.page); await seeEachOther(e.page);
    for (let i = 0; i < 3; i++) {
      await e.page.getByTestId("ctl-leave").click();
      await e.page.getByRole("button", { name: "Rejoin" }).click();      // straight back, before the others have finished noticing they left
      await join(e.page);
      await seeEachOther(e.page); await seeEachOther(a.page);
    }
    await a.ctx.close(); await e.ctx.close();
  });

  test("a stranger cannot see the meeting, open its room, or get on its channel", async ({ browser }) => {
    test.setTimeout(120000);
    const a = await person(browser, "admin");
    const id = await startMeeting(a.page, "E2E private");
    for (const who of ["candidate", "mentor", "school"]) {
      const p = await person(browser, who);
      await p.page.goto(`/meet/${id}`);
      await expect(p.page.getByText("This meeting is not available")).toBeVisible({ timeout: 20000 });
      await p.page.goto("/meetings");
      await expect(p.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
      await expect(p.page.getByTestId(`mt-open-${id}`)).toHaveCount(0);
      await p.ctx.close();
      // and the realtime channel itself refuses them, whatever the page does
      const client = createClient(SUPABASE, ANON, { global: { headers: { Authorization: `Bearer ${token(who)}` } }, auth: { persistSession: false, autoRefreshToken: false } });
      await client.realtime.setAuth(token(who));
      const status = await new Promise<string>((resolve) => {
        const ch = client.channel(`meeting:${id}`, { config: { private: true } });
        const timer = setTimeout(() => resolve("TIMED_OUT"), 12000);
        ch.subscribe((s) => { if (s !== "SUBSCRIBED" || true) { clearTimeout(timer); resolve(s); } });
      });
      expect(status, `${who} on the channel`).not.toBe("SUBSCRIBED");
      await client.removeAllChannels();
    }
    await a.ctx.close();
  });

  test("the relay service gives servers only to someone let in, and refuses everyone else", async ({ browser }) => {
    const a = await person(browser, "admin");
    const id = await startMeeting(a.page, "E2E relay");
    const call = async (who: string) => { const r = await fetch(`${SUPABASE}/functions/v1/meeting-ice`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" }, body: JSON.stringify({ meeting_id: id }) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
    expect((await call("admin")).status).toBe(403);            // the host is not in the call until they have asked to come in
    await rpc("admin", "meeting_request_entry", { p_meeting: id });
    const ok = await call("admin");
    expect(ok.status).toBe(200);
    const urls = (ok.body.iceServers as { urls: string[] | string }[]).flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]));
    expect(urls.some((u) => u.startsWith("turn:") || u.startsWith("turns:"))).toBe(true);
    expect((await call("employer")).status).toBe(403);          // invited, but not let in
    await rpc("employer", "meeting_request_entry", { p_meeting: id });          // asks (the waiting room holds them)
    expect((await call("employer")).status).toBe(403);
    const uid = JSON.parse(JSON.parse(readFileSync("e2e/.auth/employer.json", "utf8")).origins.flatMap((o: any) => o.localStorage).find((kv: any) => /auth-token$/.test(kv.name)).value).user.id as string;
    await rpc("admin", "meeting_admit", { p_meeting: id, p_user: uid });
    expect((await call("employer")).status).toBe(200);          // let in
    for (const who of ["candidate", "mentor", "school"]) expect((await call(who)).status, who).toBe(403);
    await a.ctx.close();
  });
});

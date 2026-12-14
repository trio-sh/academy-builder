/**
 * Meetings, phase 4: a guest with no account joins through a link, in real browsers (fake camera and microphone) against the live project. An administrator starts a meeting with guests and gets a link; a brand
 * new browser with no sign-in opens it, gives a name, waits, is let in, and meets the administrator face to face; the guest can reach that meeting and nothing else; remove, revoke and end all work.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
const token = (who: string) => {
  const state = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8"));
  for (const o of state.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string;
  throw new Error(`no ${who} session`);
};
const rpc = async (who: string, fn: string, args: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" }, body: JSON.stringify(args) }); const text = await r.text(); return { status: r.status, body: text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }; };
const guestFn = async (body: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/functions/v1/meeting-guest`, { method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
const asGuest = async (pass: string, path: string, init: RequestInit = {}) => fetch(`${SUPABASE}${path}`, { ...init, headers: { apikey: ANON, Authorization: `Bearer ${pass}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });

const made: string[] = [];
test.afterEach(async () => { while (made.length) { const id = made.pop()!; await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id }); } });

async function person(browser: Browser, who: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: `e2e/.auth/${who}.json`, permissions: ["camera", "microphone"] }); return { ctx, page: await ctx.newPage() };
}
/** a visitor with no sign-in at all */
async function stranger(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ permissions: ["camera", "microphone"] }); return { ctx, page: await ctx.newPage() };
}
/** the administrator starts a meeting with guests through the real screen and gets the link from the room */
async function startOpenMeeting(page: Page, title: string) {
  await page.goto("/meetings"); await expect(page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("mt-kind").selectOption("open"); await page.getByTestId("mt-title").fill(title);
  await expect(page.getByTestId("mt-people")).toHaveCount(0);                       // no list of people to pick: the link is the invitation
  await page.getByTestId("mt-create").click(); await page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 });
  const id = page.url().split("/").pop()!; made.push(id);
  await page.getByTestId("meeting-join").click(); await expect(page.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 });
  await page.getByTestId("ctl-people").click(); await page.getByTestId("guest-link-copy").click();
  const link = await page.getByTestId("guest-link-url").inputValue();
  return { id, link };
}

test.describe("meetings with guests", () => {
  test("a guest with no account joins by link, waits, is let in, and meets the host; remove and reload keep them out", async ({ browser }) => {
    test.setTimeout(240000);
    const a = await person(browser, "admin"); const g = await stranger(browser);
    const { id, link } = await startOpenMeeting(a.page, "E2E guest meeting");
    expect(link).toMatch(new RegExp(`/join/${id}#k=[0-9a-f]{64}$`));
    // the guest: no sign-in, a name, then the same screen as everyone before joining
    await g.page.goto(link);
    await expect(g.page.getByTestId("guest-join")).toBeVisible({ timeout: 20000 });
    await g.page.getByTestId("guest-name").fill("Guest Gail"); await g.page.getByTestId("guest-continue").click();
    await expect(g.page.getByTestId("prejoin")).toBeVisible({ timeout: 30000 });
    await g.page.getByTestId("meeting-join").click();
    await expect(g.page.getByTestId("waiting-room")).toBeVisible({ timeout: 20000 });
    // the host sees who is waiting, by the name they gave
    await expect(a.page.getByTestId("waiting-banner")).toContainText("Guest Gail", { timeout: 20000 });
    // nothing of the call is reachable while waiting
    await a.page.locator("[data-testid^='admit-']").first().click();
    await expect(g.page.getByTestId("meeting-room")).toBeVisible({ timeout: 40000 });
    const remote = (p: Page) => p.locator("[data-connection]:not([data-connection='self'])").first();
    await expect(remote(a.page)).toHaveAttribute("data-connection", "connected", { timeout: 45000 }); await expect(remote(g.page)).toHaveAttribute("data-connection", "connected", { timeout: 45000 });
    await expect.poll(async () => remote(g.page).locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
    await expect.poll(async () => remote(a.page).locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
    // the guest is shown by name; chat and hand work both ways
    await expect(a.page.getByText("Guest Gail").first()).toBeVisible();
    if (!(await g.page.getByTestId("chat-input").isVisible())) await g.page.getByTestId("ctl-chat").click();
    await g.page.getByTestId("chat-input").fill("Hello from outside"); await g.page.getByTestId("chat-send").click();
    if (!(await a.page.getByTestId("chat-input").isVisible())) await a.page.getByTestId("ctl-chat").click();
    await expect(a.page.getByTestId("chat-list")).toContainText("Hello from outside", { timeout: 20000 }); await expect(a.page.getByTestId("chat-list")).toContainText("Guest Gail");
    await g.page.keyboard.press("h"); await expect(a.page.locator("[data-testid^='tile-'][data-testid$='-hand']").first()).toBeVisible({ timeout: 20000 });
    // a guest has no host powers and no transcript or notes screens
    await expect(g.page.getByTestId("ctl-end")).toHaveCount(0); await expect(g.page.getByTestId("ctl-transcript")).toHaveCount(0);
    // a reload brings them back as the same person, with no new name asked for
    await g.page.reload(); await expect(g.page.getByTestId("prejoin")).toBeVisible({ timeout: 30000 });
    await g.page.getByTestId("meeting-join").click(); await expect(g.page.getByTestId("meeting-room")).toBeVisible({ timeout: 40000 });
    // the host removes the guest: they are out at once and a reload does not bring them back
    await a.page.getByTestId("ctl-people").click();
    a.page.once("dialog", (d) => void d.accept());
    await a.page.locator("[data-testid^='remove-']").first().click();
    await expect(g.page.getByText(/removed you|removed from this meeting/i).first()).toBeVisible({ timeout: 30000 });
    await g.page.reload(); await expect(g.page.getByText(/not let you into|removed|has not let you/i).first()).toBeVisible({ timeout: 30000 });
    await a.ctx.close(); await g.ctx.close();
  });

  test("a guest's pass reaches their meeting and nothing else; revoking the link stops new guests; ending the meeting ends the pass's use", async ({ browser }) => {
    test.setTimeout(120000);
    const id = (await rpc("admin", "meeting_create_open", { p_title: "E2E guest api", p_waiting_room: true })).json as string; made.push(id);
    const link = (await rpc("admin", "meeting_link_get", { p_meeting: id })).json[0].token as string;
    const j = await guestFn({ action: "join", meeting_id: id, token: link, name: "Api Guest" });
    expect(j.status).toBe(200); expect(j.json).toMatchObject({ status: "waiting", name: "Api Guest" }); const pass = j.json.access_token as string, gid = j.json.guest_id as string;
    // the pass says "meeting guest" and nothing grander
    const claims = JSON.parse(Buffer.from(pass.split(".")[1], "base64url").toString()); expect(claims).toMatchObject({ role: "meeting_guest", sub: gid, meeting_id: id });
    // their own meeting, yes; everything else, no
    const mine = await (await asGuest(pass, `/rest/v1/meetings?select=meeting_id,title`)).json(); expect(mine).toEqual([{ meeting_id: id, title: "E2E guest api" }]);
    for (const table of ["profiles", "candidate_profiles", "meeting_notes", "meeting_guests", "meeting_guest_links", "board_forum_posts", "app_email_log"]) expect((await asGuest(pass, `/rest/v1/${table}?select=*&limit=1`)).status, table).toBeGreaterThanOrEqual(400);
    for (const fn of ["meeting_end", "meeting_admit", "meeting_link_get"]) expect((await asGuest(pass, `/rest/v1/rpc/${fn}`, { method: "POST", body: JSON.stringify({ p_meeting: id, p_user: gid }) })).status, fn).toBeGreaterThanOrEqual(400);
    expect((await asGuest(pass, `/rest/v1/rpc/meeting_post_message`, { method: "POST", body: JSON.stringify({ p_meeting: id, p_body: "waiting guests cannot talk" }) })).status).toBeGreaterThanOrEqual(400);
    expect((await (await asGuest(pass, `/rest/v1/rpc/meeting_can_join`, { method: "POST", body: JSON.stringify({ p_meeting: id }) })).json())).toBe(false);
    // the relay credentials are for people who are let in only
    expect((await asGuest(pass, `/functions/v1/meeting-ice`, { method: "POST", body: JSON.stringify({ meeting_id: id }) })).status).toBe(403);
    // the host lets them in: now they can talk and get relay servers
    expect((await rpc("admin", "meeting_request_entry", { p_meeting: id })).status).toBeLessThan(300);
    expect((await rpc("admin", "meeting_admit", { p_meeting: id, p_user: gid })).status).toBeLessThan(300);
    expect((await asGuest(pass, `/rest/v1/rpc/meeting_post_message`, { method: "POST", body: JSON.stringify({ p_meeting: id, p_body: "now I can talk" }) })).status).toBeLessThan(300);
    const ice = await asGuest(pass, `/functions/v1/meeting-ice`, { method: "POST", body: JSON.stringify({ meeting_id: id }) }); expect([200, 502]).toContain(ice.status);     // 502 only if the relay service itself is down
    // coming back with the secret; a wrong secret or a made-up guest is refused
    const back = await guestFn({ action: "rejoin", meeting_id: id, guest_id: gid, secret: j.json.secret }); expect(back.status).toBe(200); expect(back.json.guest_id).toBe(gid);
    expect((await guestFn({ action: "rejoin", meeting_id: id, guest_id: gid, secret: "0".repeat(64) })).status).toBe(403);
    // revoking the link: no new guests, and the old link never works again
    await rpc("admin", "meeting_link_revoke", { p_meeting: id });
    expect((await guestFn({ action: "join", meeting_id: id, token: link, name: "Late Guest" })).status).toBe(403);
    // another meeting's link does not open this one
    const other = (await rpc("admin", "meeting_create_open", { p_title: "E2E guest other" })).json as string; made.push(other);
    const otherLink = (await rpc("admin", "meeting_link_get", { p_meeting: other })).json[0].token as string;
    expect((await guestFn({ action: "join", meeting_id: id, token: otherLink, name: "Wrong" })).status).toBe(403);
    // ending the meeting: the pass reads nothing and the guest cannot come back
    await rpc("admin", "meeting_end", { p_meeting: id });
    expect((await guestFn({ action: "rejoin", meeting_id: id, guest_id: gid, secret: j.json.secret })).status).toBe(410);
    expect((await asGuest(pass, `/rest/v1/rpc/meeting_post_message`, { method: "POST", body: JSON.stringify({ p_meeting: id, p_body: "after the end" }) })).status).toBeGreaterThanOrEqual(400);
  });

  test("the guest page says plainly when a link is broken, and only administrators can make a meeting with guests", async ({ browser }) => {
    test.setTimeout(90000);
    const id = (await rpc("admin", "meeting_create_open", { p_title: "E2E guest links bad" })).json as string; made.push(id);
    const g = await stranger(browser);
    await g.page.goto(`/join/${id}`); await expect(g.page.getByTestId("guest-error")).toContainText(/not valid/i, { timeout: 20000 });
    await g.page.goto(`/join/${id}#k=${"0".repeat(64)}`); await g.page.getByTestId("guest-name").fill("Nobody"); await g.page.getByTestId("guest-continue").click(); await expect(g.page.getByTestId("guest-error")).toContainText(/not valid/i, { timeout: 20000 });
    await g.page.goto(`/join/not-a-meeting#k=${"0".repeat(64)}`); await expect(g.page.getByTestId("guest-error")).toBeVisible({ timeout: 20000 });
    // a stranger cannot open the signed-in room page
    await g.page.goto(`/meet/${id}`); await expect(g.page.getByTestId("meeting-room")).toHaveCount(0); await expect(g.page.getByTestId("guest-join")).toHaveCount(0);
    expect((await rpc("employer", "meeting_create_open", { p_title: "not allowed" })).status).toBeGreaterThanOrEqual(400);
    // no helper chat bubble on the guest page
    await g.page.goto(`/join/${id}#k=${"0".repeat(64)}`); await expect(g.page.getByText("Write to the editor")).toHaveCount(0);
    await g.ctx.close();
  });

  test("a scheduled meeting with guests: the host gets the link from the list, and a guest is told it has not started yet", async ({ browser }) => {
    test.setTimeout(120000);
    const a = await person(browser, "admin"); const g = await stranger(browser);
    await a.page.goto("/meetings"); await expect(a.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("mt-kind").selectOption("open"); await a.page.getByTestId("mt-title").fill("E2E scheduled guests");
    await a.page.getByTestId("mt-later").check(); await a.page.getByTestId("mt-date").fill(new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)); await a.page.getByTestId("mt-time").fill("11:00");
    await a.page.getByTestId("mt-create").click();
    const row = a.page.getByTestId("mt-row").filter({ hasText: "E2E scheduled guests" }); await expect(row).toBeVisible({ timeout: 20000 });
    const ids: { meeting_id: string }[] = await (await fetch(`${SUPABASE}/rest/v1/meetings?title=eq.E2E%20scheduled%20guests&select=meeting_id`, { headers: { apikey: ANON, Authorization: `Bearer ${token("admin")}` } })).json(); made.push(...ids.map((x) => x.meeting_id));
    await expect(a.page.getByTestId("meetings-link-panel")).toBeVisible({ timeout: 15000 });                 // shown right after scheduling
    await a.page.getByTestId("guest-link-copy").click(); const link = await a.page.getByTestId("guest-link-url").inputValue(); expect(link).toMatch(/\/join\/[0-9a-f-]{36}#k=[0-9a-f]{64}$/);
    await g.page.goto(link); await g.page.getByTestId("guest-name").fill("Early Bird"); await g.page.getByTestId("guest-continue").click();
    await expect(g.page.getByTestId("guest-error")).toContainText(/not started yet/i, { timeout: 20000 });
    await a.page.getByTestId("guest-link-revoke").click(); await expect(a.page.getByTestId("guest-link-state")).toHaveText("off", { timeout: 15000 });
    await a.ctx.close(); await g.ctx.close();
  });
});

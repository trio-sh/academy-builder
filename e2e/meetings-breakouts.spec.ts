/**
 * Breakout rooms in real browsers (fake camera and microphone): the host opens rooms and puts people in them; people in different rooms are not connected to each other, people in the same room are; the host moves people
 * and joins a room; closing brings everyone back together; people can choose a room when allowed; a time limit closes the rooms by itself; a guest with no account sees the rooms and can choose one. Meetings made here are
 * ended and deleted, and the test accounts are taken off the board again.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
const token = (who: string) => { const s = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8")); for (const o of s.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string; throw new Error(`no ${who} session`); };
const uid = (who: string) => JSON.parse(Buffer.from(token(who).split(".")[1], "base64url").toString()).sub as string;
const rpc = async (who: string, fn: string, args: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" }, body: JSON.stringify(args) }); const t = await r.text(); return { status: r.status, body: t, json: (() => { try { return JSON.parse(t); } catch { return null; } })() }; };
const get = async (who: string, path: string) => (await fetch(`${SUPABASE}/rest/v1/${path}`, { headers: { apikey: ANON, Authorization: `Bearer ${token(who)}` } })).json();
async function person(browser: Browser, who: string): Promise<{ ctx: BrowserContext; page: Page }> { const ctx = await browser.newContext({ storageState: `e2e/.auth/${who}.json`, permissions: ["camera", "microphone"] }); return { ctx, page: await ctx.newPage() }; }

const made: string[] = [];
const BOARD = ["candidate", "mentor"];
test.beforeEach(async () => { for (const w of BOARD) await rpc("admin", "board_member_add", { p_email: (await get("admin", `profiles?select=email&id=eq.${uid(w)}`))[0].email }); });
test.afterEach(async () => { while (made.length) { const id = made.pop()!; await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id }); } for (const w of BOARD) await rpc("admin", "board_member_remove", { p_user: uid(w) }); });

const remotes = (p: Page) => p.locator("[data-connection]:not([data-connection='self'])");
const join = async (p: Page, id: string) => { await p.goto(`/meet/${id}`); await p.getByTestId("meeting-join").click(); await expect(p.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 }); };
const makeBoard = async (title: string) => { const r = await rpc("admin", "meeting_create", { p_kind: "board", p_title: title, p_invitees: BOARD.map(uid), p_waiting_room: false }); expect(r.status).toBe(200); made.push(r.json as string); return r.json as string; };

test.describe("breakout rooms", () => {
  test("people in different rooms are not connected; people in the same room are; the host moves people and joins a room; closing brings everyone back", async ({ browser }) => {
    test.setTimeout(300000);
    const id = await makeBoard("E2E breakout rooms");
    const a = await person(browser, "admin"), c = await person(browser, "candidate"), m = await person(browser, "mentor");
    for (const p of [a, c, m]) await join(p.page, id);
    for (const p of [a, c, m]) await expect(remotes(p.page)).toHaveCount(2, { timeout: 60000 });                // everyone sees the other two in the main room
    for (const p of [a, c, m]) await expect(remotes(p.page).first()).toHaveAttribute("data-connection", "connected", { timeout: 60000 });
    // the host opens two rooms and puts the candidate in the first and the mentor in the second
    await a.page.getByTestId("ctl-breakouts").click(); await expect(a.page.getByTestId("breakout-panel")).toBeVisible();
    await a.page.getByTestId("bo-mode-manual").check(); await a.page.getByTestId(`bo-assign-${uid("candidate")}`).selectOption("1"); await a.page.getByTestId(`bo-assign-${uid("mentor")}`).selectOption("2");
    await a.page.getByTestId("bo-start").click();
    await expect(c.page.getByTestId("breakout-banner")).toContainText("Room 1", { timeout: 20000 }); await expect(m.page.getByTestId("breakout-banner")).toContainText("Room 2", { timeout: 20000 });
    for (const p of [a, c, m]) await expect(remotes(p.page)).toHaveCount(0, { timeout: 30000 });                  // alone in their own rooms: nobody is connected to anybody
    // the host brings the mentor into the first room: the two are connected and see each other; the host (in the main room) is still alone
    await a.page.getByTestId(`bo-move-${uid("mentor")}`).selectOption("1");
    await expect(remotes(c.page)).toHaveCount(1, { timeout: 60000 }); await expect(remotes(m.page)).toHaveCount(1, { timeout: 60000 });
    await expect(remotes(c.page).first()).toHaveAttribute("data-connection", "connected", { timeout: 60000 }); await expect(c.page.getByText("Test Mentor").first()).toBeVisible(); await expect(remotes(a.page)).toHaveCount(0);
    // the host joins that room: all three together again, in the room
    await a.page.getByTestId("bo-join-1").click(); await expect(remotes(a.page)).toHaveCount(2, { timeout: 60000 }); await expect(remotes(c.page)).toHaveCount(2, { timeout: 60000 });
    await expect(a.page.getByTestId("breakout-banner")).toContainText("Room 1");
    // the database agrees: assignments are as the host set them
    const asg = await get("admin", `meeting_breakout_assignments?select=user_id,room&meeting_id=eq.${id}`); expect(Object.fromEntries(asg.map((r: any) => [r.user_id, r.room]))).toMatchObject({ [uid("candidate")]: 1, [uid("mentor")]: 1, [uid("admin")]: 1 });
    // closing: everyone is back in the main room and sees everyone again; the banner goes
    a.page.once("dialog", (d) => void d.accept()); await a.page.getByTestId("bo-end").click();
    for (const p of [a, c, m]) { await expect(p.page.getByTestId("breakout-banner")).toHaveCount(0, { timeout: 30000 }); await expect(remotes(p.page)).toHaveCount(2, { timeout: 60000 }); }
    // only the host controls the rooms
    expect((await rpc("candidate", "meeting_breakout_start", { p_meeting: id, p_names: ["A", "B"], p_assign: {} })).body).toContain("MEETING_HOST_ONLY");
    await c.page.reload(); await expect(c.page.getByTestId("ctl-breakouts")).toHaveCount(0);
    for (const p of [a, c, m]) await p.ctx.close();
  });

  test("people choose a room when allowed; a one minute limit closes the rooms by itself and brings everyone back", async ({ browser }) => {
    test.setTimeout(300000);
    const id = await makeBoard("E2E breakout choice");
    const a = await person(browser, "admin"), c = await person(browser, "candidate");
    for (const p of [a, c]) await join(p.page, id);
    await expect(remotes(a.page)).toHaveCount(1, { timeout: 60000 });
    await a.page.getByTestId("ctl-breakouts").click(); await a.page.getByTestId("bo-choice").check(); await a.page.getByTestId("bo-minutes").fill("1"); await a.page.getByTestId("bo-start").click();
    await expect(c.page.getByTestId("breakout-banner")).toContainText("Main room", { timeout: 20000 }); await expect(c.page.getByTestId("breakout-timer")).toBeVisible();
    await expect(remotes(c.page)).toHaveCount(1);                                                                       // nobody was assigned, so they are still together
    await c.page.getByTestId("breakout-choose").selectOption("2"); await expect(c.page.getByTestId("breakout-banner")).toContainText("Room 2", { timeout: 20000 });
    await expect(remotes(c.page)).toHaveCount(0, { timeout: 30000 }); await expect(remotes(a.page)).toHaveCount(0, { timeout: 30000 });
    // the limit passes: the rooms close by themselves, for everyone, and the two are together again
    for (const p of [a, c]) await expect(p.page.getByTestId("breakout-banner")).toHaveCount(0, { timeout: 100000 });
    for (const p of [a, c]) await expect(remotes(p.page)).toHaveCount(1, { timeout: 60000 });
    expect((await get("admin", `meeting_breakouts?select=status&meeting_id=eq.${id}`))[0].status).toBe("closed");
    for (const p of [a, c]) await p.ctx.close();
  });

  test("a guest with no account sees the rooms live and can choose one", async ({ browser }) => {
    test.setTimeout(240000);
    const a = await person(browser, "admin"); const gctx = await browser.newContext({ permissions: ["camera", "microphone"] }); const g = await gctx.newPage();
    await a.page.goto("/meetings"); await expect(a.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("mt-kind").selectOption("open"); await a.page.getByTestId("mt-title").fill("E2E breakout guest"); await a.page.getByTestId("mt-create").click(); await a.page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 });
    const id = a.page.url().split("/").pop()!; made.push(id);
    await a.page.getByTestId("meeting-join").click(); await expect(a.page.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 });
    await a.page.getByTestId("ctl-people").click(); await a.page.getByTestId("guest-link-copy").click(); const link = await a.page.getByTestId("guest-link-url").inputValue();
    await g.goto(link); await g.getByTestId("guest-name").fill("Guest Gail"); await g.getByTestId("guest-continue").click(); await g.getByTestId("meeting-join").click();
    await a.page.locator("[data-testid^='admit-']").first().click(); await expect(g.getByTestId("meeting-room")).toBeVisible({ timeout: 40000 });
    await a.page.getByTestId("ctl-breakouts").click(); await a.page.getByTestId("bo-choice").check(); await a.page.getByTestId("bo-start").click();
    await expect(g.getByTestId("breakout-banner")).toBeVisible({ timeout: 30000 });                                    // the guest's own feed carries it
    await g.getByTestId("breakout-choose").selectOption("1"); await expect(g.getByTestId("breakout-banner")).toContainText("Room 1", { timeout: 20000 }); await expect(remotes(g)).toHaveCount(0, { timeout: 30000 });
    expect((await get("admin", `meeting_breakout_assignments?select=room&meeting_id=eq.${id}`)).map((r: any) => r.room)).toContain(1);
    await a.ctx.close(); await gctx.close();
  });
});

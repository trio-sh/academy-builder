/**
 * The board flag, in real browsers: an administrator adds a person to the board by the email address of their account (the person stays what they were, not an administrator); that person can then open the
 * Board forum and start a board meeting with the administrator; an employer who is not on the board cannot; taking the person off the board closes the forum to them again. Whatever a test adds is removed again.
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
async function person(browser: Browser, who: string): Promise<{ ctx: BrowserContext; page: Page }> { const ctx = await browser.newContext({ storageState: `e2e/.auth/${who}.json` }); return { ctx, page: await ctx.newPage() }; }

const made: string[] = []; let candidateId = "";
test.beforeEach(async () => { candidateId = uid("candidate"); });
test.afterEach(async () => {
  while (made.length) { const id = made.pop()!; await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id }); }
  if (candidateId) await rpc("admin", "board_member_remove", { p_user: candidateId });            // leave the test account as it was
});

test.describe("the board flag", () => {
  test("an administrator adds a person by email; they get the Board forum and board meetings but not the administrator's screens; removal takes it away", async ({ browser }) => {
    test.setTimeout(240000);
    const email: string = (await get("admin", `profiles?select=email&id=eq.${candidateId}`))[0].email;
    const a = await person(browser, "admin"), c = await person(browser, "candidate"), e = await person(browser, "employer");
    // before: the candidate is not on the board (the page is closed, the board meeting is not offered, the data is empty)
    await c.page.goto("/board-forum"); await expect(c.page.getByTestId("board-forum-closed")).toBeVisible({ timeout: 20000 });
    expect(await get("candidate", "board_forum_posts?select=post_id")).toEqual([]);
    // the administrator adds them through the real screen; an unknown address is refused with a reason
    await a.page.goto("/board-members"); await expect(a.page.getByTestId("board-members-page")).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("bm-email").fill("nobody-here@example.invalid"); await a.page.getByTestId("bm-add").click(); await expect(a.page.getByTestId("bm-error")).toContainText("No active account", { timeout: 15000 });
    await a.page.getByTestId("bm-email").fill(email); await a.page.getByTestId("bm-add").click();
    await expect(a.page.getByTestId("bm-row").filter({ hasText: email })).toBeVisible({ timeout: 15000 });
    // the candidate is on the board now, and is still a candidate: the forum opens, a board meeting can be started with the administrator, the administrator screens stay closed to them
    await c.page.goto("/board-forum"); await expect(c.page.getByTestId("board-forum")).toBeVisible({ timeout: 20000 });
    await c.page.goto("/meetings"); await expect(c.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
    await expect(c.page.getByTestId("mt-kind").locator("option[value='board']")).toHaveCount(1, { timeout: 20000 });
    await expect(c.page.getByTestId("mt-kind").locator("option[value='admin_employer']")).toHaveCount(0);
    await expect(c.page.getByTestId("mt-kind").locator("option[value='open']")).toHaveCount(0);
    await c.page.getByTestId("mt-kind").selectOption("board"); await c.page.getByTestId("mt-title").fill("E2E board by member");
    const adm = c.page.getByTestId("mt-people").locator("li", { hasText: "Test Admin" }).first(); await expect(adm).toBeVisible({ timeout: 15000 }); await adm.locator("input").check();
    await c.page.getByTestId("mt-create").click(); await c.page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 }); made.push(c.page.url().split("/").pop()!);
    await c.page.goto("/board-members"); await expect(c.page.getByTestId("board-members-page")).toHaveCount(0, { timeout: 15000 });           // not an administrator screen for them
    expect((await rpc("candidate", "board_member_add", { p_email: email })).body).toContain("BOARD_ADMIN_ONLY");
    // an employer who is not on the board gets nothing
    await e.page.goto("/board-forum"); await expect(e.page.getByTestId("board-forum-closed")).toBeVisible({ timeout: 20000 });
    // removal: the confirm dialog is accepted; the forum closes again for the candidate
    a.page.on("dialog", (d) => void d.accept());
    await a.page.goto("/board-members"); await a.page.getByTestId("bm-row").filter({ hasText: email }).getByTestId("bm-remove").click();
    await expect(a.page.getByTestId("bm-row").filter({ hasText: email })).toHaveCount(0, { timeout: 15000 });
    await c.page.goto("/board-forum"); await expect(c.page.getByTestId("board-forum-closed")).toBeVisible({ timeout: 20000 });
    for (const p of [a, c, e]) await p.ctx.close();
  });
});

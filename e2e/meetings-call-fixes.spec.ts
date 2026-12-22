/**
 * The screens of the 16 December call fixes, in a real browser: inviting anyone by email address (no account needed), a confirmation before ending a meeting and a way to reopen it, the administrator's
 * minutes outline, and the optional email box a guest sees. Nothing here sends an email; every meeting made is ended and deleted again, and the outline is put back as it was.
 */
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
const token = (who: string) => { const s = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8")); for (const o of s.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string; throw new Error("no token"); };
const rpc = async (fn: string, args: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token("admin")}`, "Content-Type": "application/json" }, body: JSON.stringify(args) }); const t = await r.text(); return { ok: r.ok, json: t ? JSON.parse(t) : null }; };
test.use({ storageState: "e2e/.auth/admin.json" });

const made: string[] = [];
test.afterEach(async () => { while (made.length) { const id = made.pop()!; await rpc("meeting_end", { p_meeting: id }); await rpc("meeting_delete", { p_meeting: id }); } });

test("an address with no account becomes a guest instead of being turned away", async ({ page }) => {
  await page.goto("/meetings"); await expect(page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("mt-kind").selectOption("board");
  await page.getByTestId("mt-lookup").fill("someone.outside@example.org"); await page.getByTestId("mt-lookup-add").click();
  await expect(page.getByTestId("mt-lookup-msg")).toContainText("as a guest");
  await expect(page.getByTestId("mt-guest-invites")).toContainText("someone.outside@example.org");
  await page.getByTestId("mt-lookup").fill("not an address"); await page.getByTestId("mt-lookup-add").click();
  await expect(page.getByTestId("mt-lookup-msg")).toContainText("full email address");
  await page.getByRole("button", { name: "Remove someone.outside@example.org" }).click();
  await expect(page.getByTestId("mt-guest-invites")).toHaveCount(0);
  await page.getByTestId("mt-kind").selectOption("open");                                                    // meetings with guests: the same box, no list of accounts
  await expect(page.getByTestId("mt-lookup")).toBeVisible(); await expect(page.getByTestId("mt-people")).toBeHidden();
});

test("ending asks first; an ended meeting can be reopened", async ({ page }) => {
  const c = await rpc("meeting_create_open", { p_title: "E2E end and reopen", p_starts: null, p_duration: 60, p_timezone: null, p_recurrence: "none", p_waiting_room: true }); const id = c.json as string; made.push(id);
  await page.goto("/meetings");
  const end = page.getByTestId(`mt-end-${id}`); await expect(end).toBeVisible({ timeout: 20000 });
  const asked: string[] = []; page.once("dialog", (d) => { asked.push(d.message()); void d.dismiss(); }); await end.click();
  expect(asked).toHaveLength(1); expect(asked[0]).toContain("End \"E2E end and reopen\"");                     // it asked first
  await page.waitForTimeout(1500);
  await expect(page.getByTestId(`mt-open-${id}`)).toBeVisible();                                                // still open: the host said no
  const status = async () => { const r = await fetch(`${SUPABASE}/rest/v1/meetings?select=status&meeting_id=eq.${id}`, { headers: { apikey: ANON, Authorization: `Bearer ${token("admin")}` } }); return (await r.json())[0].status as string; };
  expect(await status()).toBe("open");
  page.once("dialog", (d) => void d.accept()); await end.click();
  const reopen = page.getByTestId(`mt-reopen-${id}`); await expect(reopen).toBeVisible({ timeout: 15000 });
  await reopen.click();
  await expect(page.getByTestId(`mt-open-${id}`)).toBeVisible({ timeout: 15000 });
});

test("the administrator sets the minutes outline, sees it again, and goes back to the standard one", async ({ page }) => {
  const before = (await rpc("minutes_template_get", { p_scope: "open" })).json;
  try {
    await page.goto("/dashboard/admin/minutes-outline"); await expect(page.getByTestId("minutes-outline")).toBeVisible({ timeout: 20000 });
    await page.getByTestId("mo-scope").selectOption("open");
    await expect(page.getByTestId("mo-title-0")).toHaveValue("Summary", { timeout: 15000 });
    for (let i = 0; i < 4; i++) await page.getByTestId("mo-remove-2").click();                                    // down to two headings
    await page.getByTestId("mo-title-0").fill("Agenda"); await page.getByTestId("mo-guidance-0").fill("what was on the table");
    await page.getByTestId("mo-title-1").fill("Agenda");
    await expect(page.getByTestId("mo-problem-1")).toContainText("different title"); await expect(page.getByTestId("mo-save")).toBeDisabled();
    await page.getByTestId("mo-title-1").fill("Next steps"); await page.getByTestId("mo-guidance-1").fill("");
    await page.getByTestId("mo-add").click(); await page.getByTestId("mo-title-2").fill("Polls"); await expect(page.getByTestId("mo-problem-2")).toContainText("added for you");
    await page.getByTestId("mo-remove-2").click();
    await page.getByTestId("mo-save").click();
    await expect.poll(async () => JSON.stringify((await rpc("minutes_template_get", { p_scope: "open" })).json)).toBe(JSON.stringify([{ title: "Agenda", guidance: "what was on the table" }, { title: "Next steps" }]));
    await page.reload(); await page.getByTestId("mo-scope").selectOption("open");
    await expect(page.getByTestId("mo-title-0")).toHaveValue("Agenda", { timeout: 15000 }); await expect(page.getByTestId("mo-title-1")).toHaveValue("Next steps");
    page.once("dialog", (d) => void d.accept()); await page.getByTestId("mo-reset").click();
    await expect(page.getByTestId("mo-title-0")).toHaveValue("Summary", { timeout: 15000 });
    expect((await rpc("minutes_template_get", { p_scope: "open" })).json).toBeNull();
  } finally {
    if (before) await rpc("minutes_template_save", { p_scope: "open", p_sections: before }); else await rpc("minutes_template_reset", { p_scope: "open" });
  }
});

test("a guest with a link sees an optional box to be emailed the minutes", async ({ browser }) => {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await page.goto(`/join/00000000-0000-4000-8000-000000000000#k=${"a".repeat(64)}`);
  await expect(page.getByTestId("guest-email")).toBeVisible({ timeout: 15000 }); await expect(page.getByTestId("guest-name")).toBeVisible();
  await ctx.close();
});

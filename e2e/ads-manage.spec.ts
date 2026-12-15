/**
 * Internal ads, the administrator's screen, in a real browser against the live project: create (with the mistakes the screen explains), preview exactly as shown, edit, pause, activate, delete,
 * upload a picture, and the public side following each step; and nobody but an administrator reaching the screen. Every ad and picture made here is removed again.
 */
import { test, expect } from "@playwright/test";
import { ANON, SUPABASE, PREFIX, cleanup, get, made, name, onlyOurAdsAreLive, rpc, token, visit } from "./ads-helpers";

test.beforeAll(async () => { await cleanup(); });
test.afterEach(async () => { await cleanup(); });
test.afterAll(async () => { await cleanup(); });
test.beforeEach(async () => { await onlyOurAdsAreLive(); });

const byHeadline = async (h: string) => ((await get("admin", `ads?headline=eq.${encodeURIComponent(h)}&select=*`)) as any[]);
const publicSees = async (browser: import("@playwright/test").Browser, path: string, placement: string, present: string | null, absent: string[] = []) => {
  const v = await visit(browser, null); await v.page.goto(path);
  if (present) { await expect(v.page.getByTestId("ad-headline")).toHaveText(present, { timeout: 25000 }); }
  else { await v.page.waitForTimeout(6000); expect(await v.page.getByTestId(`ad-slot-${placement}`).count()).toBe(0); }
  for (const a of absent) expect(await v.page.getByText(a, { exact: true }).count()).toBe(0);
  await v.ctx.close();
};

test("the screen is in the administrator's menu, and only an administrator reaches it", async ({ browser }) => {
  const a = await visit(browser, "admin"); await a.page.goto("/dashboard/admin");
  await a.page.getByRole("link", { name: "Ads", exact: true }).first().click(); await expect(a.page).toHaveURL(/\/dashboard\/admin\/ads$/); await expect(a.page.getByTestId("ads-admin")).toBeVisible({ timeout: 20000 });
  await expect(a.page.getByRole("heading", { name: "Ads", exact: true })).toBeVisible();
  await expect(a.page.locator('[data-testid="ad-row"]', { hasText: "Probation Blueprint" })).toBeVisible(); await a.ctx.close();     // the seeded drafts are there
  for (const who of ["employer", "candidate"] as const) {
    const v = await visit(browser, who); await v.page.goto("/dashboard/admin/ads"); await v.page.waitForTimeout(3000);
    expect(await v.page.getByTestId("ads-admin").count(), who).toBe(0); expect(v.page.url(), who).not.toMatch(/\/dashboard\/admin/); await v.ctx.close();
  }
  const anon = await visit(browser, null); await anon.page.goto("/dashboard/admin/ads"); await anon.page.waitForTimeout(3000); expect(await anon.page.getByTestId("ads-admin").count()).toBe(0); await anon.ctx.close();
});

test("an administrator creates, previews, edits, pauses, activates and deletes an ad, and the public side follows every step", async ({ browser }) => {
  test.setTimeout(240000);
  const first = name("created on screen"), second = name("edited on screen");
  const a = await visit(browser, "admin"); const page = a.page; await page.goto("/dashboard/admin/ads"); await expect(page.getByTestId("ads-admin")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("ads-new").click(); await expect(page.getByTestId("ad-editor")).toBeVisible();

  // the mistakes the screen explains, before anything is sent
  await page.getByTestId("ad-save").click();
  for (const f of ["headline", "line", "button_label", "link"]) await expect(page.getByTestId(`ad-problem-${f}`)).toBeVisible();
  await page.getByTestId("ad-field-headline").fill(first); await page.getByTestId("ad-field-line").fill("Made on the real screen by the browser test."); await page.getByTestId("ad-field-button_label").fill("See employers");
  for (const bad of ["javascript:alert(1)", "http://example.com", "//evil.example.com", "mailto:a@b.co"]) { await page.getByTestId("ad-field-link").fill(bad); await page.getByTestId("ad-save").click(); await expect(page.getByTestId("ad-problem-link"), bad).toBeVisible(); }
  expect(await byHeadline(first)).toEqual([]);                                                                                  // nothing was saved
  await page.getByTestId("ad-field-link").fill("/platform");
  await page.getByTestId("ad-field-starts_at").fill("2027-03-02T10:00"); await page.getByTestId("ad-field-ends_at").fill("2027-03-01T10:00"); await page.getByTestId("ad-save").click(); await expect(page.getByTestId("ad-problem-ends_at")).toBeVisible();
  await page.getByTestId("ad-field-starts_at").fill(""); await page.getByTestId("ad-field-ends_at").fill("");
  await page.getByTestId("ad-field-priority").fill("700"); await page.getByTestId("ad-save").click(); await expect(page.getByTestId("ad-problem-priority")).toBeVisible(); await page.getByTestId("ad-field-priority").fill("70");

  await page.getByTestId("ad-field-audience").selectOption("employer"); await page.getByTestId("ad-field-format").selectOption("inline"); await page.getByTestId("ad-field-status").selectOption("active"); await page.getByTestId("ad-topic-employers").check();
  // the preview is the real card in the real space
  const prev = page.getByTestId("ad-preview-inline-card"); await expect(prev.getByTestId("ad-headline")).toHaveText(first); await expect(prev.getByTestId("ad-button")).toHaveText("See employers"); await expect(prev.getByTestId("ad-button")).toHaveAttribute("href", "/platform");
  await expect(page.getByTestId("ad-preview-popup-card").getByTestId("ad-headline")).toHaveText(first); await expect(prev.getByText("From The 3rd Academy")).toBeVisible();
  const previewHeight = (await page.getByTestId("ad-preview-inline").boundingBox())!.height;

  await page.getByTestId("ad-save").click();
  const row = page.locator('[data-testid="ad-row"]', { hasText: first }); await expect(row).toBeVisible({ timeout: 20000 }); await expect(row.getByTestId("ad-standing")).toHaveText("live");
  const [saved] = await byHeadline(first); expect(saved).toMatchObject({ status: "active", audience: "employer", priority: 70, topics: ["employers"], link: "/platform" }); made.push(saved.ad_id);
  await expect(page.getByTestId("ad-editor")).toHaveCount(0);

  // the public side follows: the ad is on the employer page, in a space of the height the preview showed
  const pub = await visit(browser, null); await pub.page.goto("/employers"); await expect(pub.page.getByTestId("ad-headline")).toHaveText(first, { timeout: 25000 });
  expect(Math.round((await pub.page.getByTestId("ad-slot-employers-end").boundingBox())!.height)).toBe(Math.round(previewHeight)); await pub.ctx.close();

  // edit
  await row.getByTestId("ad-edit").click(); await expect(page.getByTestId("ad-field-headline")).toHaveValue(first); await page.getByTestId("ad-field-headline").fill(second); await page.getByTestId("ad-save").click();
  const row2 = page.locator('[data-testid="ad-row"]', { hasText: second }); await expect(row2).toBeVisible({ timeout: 20000 }); expect(await page.locator('[data-testid="ad-row"]', { hasText: first }).count()).toBe(0);
  await publicSees(browser, "/employers", "employers-end", second, [first]);

  // pause: gone from the public side at once
  await row2.getByTestId("ad-pause").click(); await expect(row2.getByTestId("ad-standing")).toHaveText("paused", { timeout: 20000 }); await expect(row2.getByTestId("ad-activate")).toBeVisible();
  await publicSees(browser, "/employers", "employers-end", null);
  // active again
  await row2.getByTestId("ad-activate").click(); await expect(row2.getByTestId("ad-standing")).toHaveText("live", { timeout: 20000 }); await publicSees(browser, "/employers", "employers-end", second);
  // delete, with a confirmation first
  await row2.getByTestId("ad-delete").click(); await expect(row2.getByTestId("ad-delete-confirm")).toBeVisible(); expect((await byHeadline(second)).length).toBe(1);
  await row2.getByTestId("ad-delete-confirm").click(); await expect(page.locator('[data-testid="ad-row"]', { hasText: second })).toHaveCount(0, { timeout: 20000 });
  expect(await byHeadline(second)).toEqual([]); await publicSees(browser, "/employers", "employers-end", null);
  await a.ctx.close();
});

test("an administrator adds a picture, which needs a description, and the public sees it with its size and description", async ({ browser }) => {
  test.setTimeout(120000);
  const headline = name("with a picture"); let stored: string | null = null;
  const a = await visit(browser, "admin"); const page = a.page; await page.goto("/dashboard/admin/ads"); await page.getByTestId("ads-new").click();
  await page.getByTestId("ad-field-headline").fill(headline); await page.getByTestId("ad-field-line").fill("An ad with a small picture."); await page.getByTestId("ad-field-button_label").fill("Look"); await page.getByTestId("ad-field-link").fill("/platform");
  await page.getByTestId("ad-field-audience").selectOption("employer"); await page.getByTestId("ad-field-status").selectOption("active"); await page.getByTestId("ad-topic-employers").check();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");
  await page.getByTestId("ad-upload").setInputFiles({ name: "e2e-ads.png", mimeType: "image/png", buffer: png });
  await expect(page.getByTestId("ad-field-image_url")).toHaveValue(/\/storage\/v1\/object\/public\/site-media\/e2e-ads-.*\.png$/, { timeout: 20000 });
  stored = (await page.getByTestId("ad-field-image_url").inputValue()).split("/site-media/")[1];
  try {
    await page.getByTestId("ad-save").click(); await expect(page.getByTestId("ad-problem-image_alt")).toBeVisible(); expect(await byHeadline(headline)).toEqual([]);          // a picture needs a description
    await page.getByTestId("ad-field-image_alt").fill("A small test picture"); await expect(page.getByTestId("ad-preview-inline-card").locator("img")).toHaveAttribute("alt", "A small test picture");
    await page.getByTestId("ad-save").click(); await expect(page.locator('[data-testid="ad-row"]', { hasText: headline })).toBeVisible({ timeout: 20000 });
    const [saved] = await byHeadline(headline); made.push(saved.ad_id);
    const pub = await visit(browser, null); await pub.page.goto("/employers"); const img = pub.page.getByTestId("ad-headline").filter({ hasText: headline }).locator("xpath=ancestor::article").locator("img");
    await expect(img).toBeVisible({ timeout: 25000 }); await expect(img).toHaveAttribute("alt", "A small test picture"); await expect(img).toHaveAttribute("width", "56"); await expect(img).toHaveAttribute("height", "56");
    await img.scrollIntoViewIfNeeded(); await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true); await pub.ctx.close();
  } finally {
    if (stored) await fetch(`${SUPABASE}/storage/v1/object/site-media/${stored}`, { method: "DELETE", headers: { apikey: ANON, Authorization: `Bearer ${token("admin")}` } });
    await a.ctx.close();
  }
  const gone = await fetch(`${SUPABASE}/storage/v1/object/public/site-media/${stored}?nocache=${Date.now()}`, { headers: { "Cache-Control": "no-cache" } }); expect(gone.status).toBeGreaterThanOrEqual(400);
});

test("the administrator's list shows the seeded drafts, none of them live, and nothing but the test's own ads is left behind", async () => {
  const drafts = (await get("admin", `ads?headline=in.(${["Probation Blueprint", "AI-Ready Behaviors", "Evidence beyond the interview", "Reports candidates choose to share"].map((h) => `"${h}"`).join(",")})&select=headline,status,audience`)) as any[];
  expect(drafts.length).toBe(4); expect(drafts.every((d) => d.status === "draft")).toBe(true);
  expect(((await rpc("anon", "ads_public")).json as any[]).filter((a) => !a.headline.startsWith(PREFIX))).toEqual([]);
});

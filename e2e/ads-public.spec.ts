/**
 * Internal ads, as visitors and signed-in people meet them, in a real browser against the live project: the reserved space and the ad that suits the page, no layout shift, rotation across pages,
 * the pop-up (comes, goes by itself, once a visit, never on the wrong pages or while typing), views and clicks counted, employers and candidates each seeing their own side, and a failing ad service
 * showing no ad while the page works. Every ad made here is removed again.
 */
import { test, expect } from "@playwright/test";
import { cleanup, makeAd, onlyOurAdsAreLive, rpc, slotOf, totals, visit, name } from "./ads-helpers";

test.beforeAll(async () => { await cleanup(); });
test.afterEach(async () => { await cleanup(); });
test.afterAll(async () => { await cleanup(); });
test.beforeEach(async () => { await onlyOurAdsAreLive(); });

const metrics = (page: import("@playwright/test").Page, placement: string) => page.evaluate((p) => {
  const slot = document.querySelector(`[data-testid="ad-slot-${p}"]`)!.getBoundingClientRect(); const footer = document.querySelector("footer")!.getBoundingClientRect();
  // what the ad can affect: the space's own height, and how far the footer sits below it (the page above may still be settling its own fonts and pictures)
  return { slotHeight: Math.round(slot.height), gapToFooter: Math.round(footer.top - slot.top) };
}, placement);

test.describe("the inline ad", () => {
  test("a visitor sees a reserved space and the ad that suits the page", async ({ browser }) => {
    const emp = await makeAd({ headline: name("employer page ad"), audience: "employer", topics: ["employers"] });
    const cand = await makeAd({ headline: name("platform page ad"), audience: "candidate", topics: ["platform"] });
    const v = await visit(browser, null);
    await v.page.goto("/employers"); await slotOf(v.page, "employers-end");
    await expect(v.page.getByTestId(`ad-${emp.id}`)).toBeVisible({ timeout: 20000 }); await expect(v.page.getByTestId("ad-headline")).toHaveText(emp.headline);
    await expect(v.page.getByText("From The 3rd Academy").first()).toBeVisible(); expect(await v.page.getByTestId(`ad-${cand.id}`).count()).toBe(0);
    await expect(v.page.getByTestId("ad-button")).toHaveAttribute("href", "/platform");
    await v.page.goto("/platform"); await slotOf(v.page, "platform-end");
    await expect(v.page.getByTestId(`ad-${cand.id}`)).toBeVisible({ timeout: 20000 }); expect(await v.page.getByTestId(`ad-${emp.id}`).count()).toBe(0);
    expect(v.errors).toEqual([]); await v.ctx.close();
  });

  test("the space is held before the ad arrives and nothing on the page moves when it does", async ({ browser }) => {
    const ad = await makeAd({ topics: ["employers"] });
    const v = await visit(browser, null);
    await v.page.route("**/rest/v1/rpc/ads_public", async (r) => { await new Promise((res) => setTimeout(res, 3000)); await r.continue(); });
    await v.page.goto("/employers");
    const slot = v.page.getByTestId("ad-slot-employers-end"); await slot.waitFor({ state: "attached", timeout: 20000 }); await expect(slot).toHaveAttribute("data-state", "loading");
    const before = await metrics(v.page, "employers-end");
    expect(before.slotHeight).toBeGreaterThanOrEqual(130);                                                       // 132 on a wide screen, 184 on a phone
    await expect(slot).toHaveAttribute("data-state", "ad", { timeout: 20000 }); await expect(v.page.getByTestId(`ad-${ad.id}`)).toBeVisible();
    expect(await metrics(v.page, "employers-end")).toEqual(before);
    await v.ctx.close();
  });

  test("the space is the same height on a phone, and the ad does not spill out of it", async ({ browser }) => {
    const ad = await makeAd({ headline: name("a rather long headline for a narrow screen"), line: "x".repeat(140), topics: ["employers"] });
    const ctx = await browser.newContext({ viewport: { width: 375, height: 700 } }); const page = await ctx.newPage();
    await page.route("**/rest/v1/rpc/ads_public", async (r) => { await new Promise((res) => setTimeout(res, 2500)); await r.continue(); });
    await page.goto("/employers"); const slot = page.getByTestId("ad-slot-employers-end"); await slot.waitFor({ state: "attached", timeout: 20000 });
    const before = await metrics(page, "employers-end"); expect(before.slotHeight).toBe(184);
    await expect(page.getByTestId(`ad-${ad.id}`)).toBeVisible({ timeout: 20000 });
    expect(await metrics(page, "employers-end")).toEqual(before);
    const card = await page.getByTestId(`ad-${ad.id}`).boundingBox(); const box = await slot.boundingBox(); expect(card!.height).toBeLessThanOrEqual(box!.height + 1); expect(card!.width).toBeLessThanOrEqual(box!.width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);        // no sideways scroll
    await ctx.close();
  });

  test("only an ad that is live shows: not a draft, a paused ad, one not started, one ended, or one over its cap", async ({ browser }) => {
    const live = await makeAd({ headline: name("the live one"), topics: ["employers"], priority: 10 });
    const day = 86400e3, others = [
      await makeAd({ status: "draft", topics: ["employers"], priority: 100 }), await makeAd({ status: "paused", topics: ["employers"], priority: 100 }),
      await makeAd({ starts_at: new Date(Date.now() + day).toISOString(), topics: ["employers"], priority: 100 }),
      await makeAd({ starts_at: new Date(Date.now() - 3 * day).toISOString(), ends_at: new Date(Date.now() - day).toISOString(), topics: ["employers"], priority: 100 }),
      await makeAd({ max_impressions: 1, topics: ["employers"], priority: 100 })];
    expect((await rpc("anon", "ad_count", { p_ad: others[4].id, p_kind: "impression", p_placement: "home-end" })).json).toBe("counted");   // now over its cap
    for (let i = 0; i < 3; i++) {
      const v = await visit(browser, null); await v.page.goto("/employers"); await slotOf(v.page, "employers-end");
      await expect(v.page.getByTestId(`ad-${live.id}`)).toBeVisible({ timeout: 20000 });
      for (const o of others) expect(await v.page.getByTestId(`ad-${o.id}`).count()).toBe(0);
      await v.ctx.close();
    }
  });

  test("the ad changes from page to page, so a slot rotates between the ads that suit it", async ({ browser }) => {
    const a = await makeAd({ headline: name("rotation A") }), b = await makeAd({ headline: name("rotation B") });
    const v = await visit(browser, null); const seen: string[] = [];
    for (const path of ["/", "/platform", "/employers", "/schools", "/about", "/careers"]) {
      await v.page.goto(path); const id = await v.page.locator("[data-ad-id]").first().getAttribute("data-ad-id", { timeout: 20000 }); seen.push(id!);
    }
    expect(new Set(seen)).toEqual(new Set([a.id, b.id])); expect(seen.join(",")).not.toMatch(new RegExp(`(${a.id},){3}|(${b.id},){3}`));
    await v.ctx.close();
  });

  test("a signed-in employer sees employer ads, a signed-in candidate candidate ads, and a visitor on an employer page leans to employer ads", async ({ browser }) => {
    test.setTimeout(240000);
    const c = [await makeAd({ headline: name("for candidates 1"), audience: "candidate" }), await makeAd({ headline: name("for candidates 2"), audience: "candidate" })];
    const e = [await makeAd({ headline: name("for employers 1"), audience: "employer" }), await makeAd({ headline: name("for employers 2"), audience: "employer" })];
    const both = await makeAd({ headline: name("for both"), audience: "both", priority: 0 });
    for (const [who, mine, other] of [["employer", e, c], ["candidate", c, e]] as const) {
      const allowed = [...mine.map((a) => a.id), both.id], v = await visit(browser, who);
      for (const path of ["/", "/platform", "/employers", "/schools"]) {
        await v.page.goto(path); const shown = await v.page.locator("[data-ad-id]").first().getAttribute("data-ad-id", { timeout: 20000 });
        expect(allowed, `${who} on ${path}`).toContain(shown); expect(other.map((a) => a.id)).not.toContain(shown);
      }
      await v.ctx.close();
      // and when the choice is forced to be a random one (the exploration share), whichever place in the list it falls on, it is still never the other side's ad
      for (const r of [0.01, 0.3, 0.5, 0.7, 0.99]) {
        const x = await visit(browser, who); await x.page.addInitScript((n) => { Math.random = () => n; }, r); await x.page.goto("/employers");
        const shown = await x.page.locator("[data-ad-id]").first().getAttribute("data-ad-id", { timeout: 20000 }); expect(allowed, `${who} exploring at ${r}`).toContain(shown); await x.ctx.close();
      }
    }
    const v = await visit(browser, null); await v.page.goto("/employers"); expect(e.map((a) => a.id)).toContain(await v.page.locator("[data-ad-id]").first().getAttribute("data-ad-id", { timeout: 20000 })); await v.ctx.close();
  });

  test("a view and a click are each counted once, for the ad, and the administrator's screen shows them with the click-through rate", async ({ browser }) => {
    const ad = await makeAd({ headline: name("counted"), topics: ["employers"] });
    const v = await visit(browser, null); await v.page.goto("/employers"); await slotOf(v.page, "employers-end");
    await expect(v.page.getByTestId(`ad-${ad.id}`)).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => (await totals(ad.id)).views, { timeout: 15000, intervals: [500] }).toBe(1);
    await v.page.waitForTimeout(1500); expect(await totals(ad.id)).toEqual({ views: 1, clicks: 0 });                 // one view for one showing, not more
    await v.page.getByTestId("ad-button").click(); await expect(v.page).toHaveURL(/\/platform$/);
    await expect.poll(async () => (await totals(ad.id)).clicks, { timeout: 15000, intervals: [500] }).toBe(1);
    const rows = (await rpc("admin", "ad_totals")).json; expect(rows.find((r: any) => r.ad_id === ad.id)).toMatchObject({ views: 1, clicks: 1 });
    const placed = (await (await fetch(`${process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co"}/rest/v1/ad_daily_counts?ad_id=eq.${ad.id}&select=placement,impressions,clicks`, { headers: { apikey: process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV", Authorization: `Bearer ${(await import("./ads-helpers")).token("admin")}` } })).json()) as any[];
    expect(placed).toEqual([{ placement: "employers-end", impressions: 1, clicks: 1 }]);
    await v.ctx.close();
    const a = await visit(browser, "admin"); await a.page.goto("/dashboard/admin/ads");
    const row = a.page.locator(`[data-testid="ad-row"][data-ad-id="${ad.id}"]`); await expect(row).toBeVisible({ timeout: 20000 });
    await expect(row.getByTestId("ad-views")).toHaveText("1 views"); await expect(row.getByTestId("ad-clicks")).toHaveText("1 clicks"); await expect(row.getByTestId("ad-ctr")).toHaveText("100.0%");
    await row.getByTestId("ad-stats").click(); await expect(row.getByTestId("ad-detail")).toContainText("employers-end"); await a.ctx.close();
  });

  test("a counting call for an ad that is not live, a place that does not exist or a made-up kind changes nothing", async () => {
    const draft = await makeAd({ status: "draft" }), live = await makeAd({});
    expect((await rpc("anon", "ad_count", { p_ad: draft.id, p_kind: "impression", p_placement: "home-end" })).json).toBe("ineligible");
    expect((await rpc("anon", "ad_count", { p_ad: live.id, p_kind: "impression", p_placement: "made-up-place" })).json).toBe("invalid");
    expect((await rpc("anon", "ad_count", { p_ad: live.id, p_kind: "purchase", p_placement: "home-end" })).json).toBe("invalid");
    expect(await totals(draft.id)).toEqual({ views: 0, clicks: 0 }); expect(await totals(live.id)).toEqual({ views: 0, clicks: 0 });
    for (const who of ["anon", "employer", "candidate"] as const) expect((await rpc(who, "ad_save", { p: { headline: "Not allowed", line: "Not allowed", button_label: "No", link: "/x", audience: "both" } })).status, who).not.toBe(200);
    expect((await rpc("anon", "ad_totals")).status).not.toBe(200); expect(((await rpc("employer", "ad_totals")).json as unknown[]).length).toBe(0);
  });
});

test.describe("the pop-up", () => {
  test("comes after a few seconds, closes by itself, and does not come again in the same visit", async ({ browser }) => {
    test.setTimeout(120000);
    const ad = await makeAd({ headline: name("popup"), format: "popup" });
    const v = await visit(browser, null); await v.page.goto("/platform");
    const popup = v.page.getByTestId("ad-popup"); expect(await popup.count()).toBe(0);
    await expect(popup).toBeVisible({ timeout: 25000 }); await expect(popup).toHaveAttribute("aria-label", "From The 3rd Academy"); await expect(popup.getByTestId("ad-headline")).toHaveText(ad.headline);
    await expect(popup).toHaveAttribute("data-state", "open");
    expect(await v.page.evaluate(() => (document.activeElement?.closest("[data-testid=ad-popup]") ? "inside" : "outside"))).toBe("outside");     // takes no focus
    const box = await popup.boundingBox(); const vp = v.page.viewportSize()!; expect(box!.x).toBeLessThan(vp.width / 2); expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height);        // a small card at the lower left, not the whole page
    expect(box!.width).toBeLessThanOrEqual(361); expect(box!.height).toBeLessThan(vp.height / 3);
    await expect(popup).toHaveCount(0, { timeout: 20000 });                                                                                          // gone by itself
    expect((await totals(ad.id)).views).toBe(1);
    await v.page.goto("/employers"); await v.page.waitForTimeout(9000); expect(await v.page.getByTestId("ad-popup").count()).toBe(0);               // not on the next page
    await v.page.reload(); await v.page.waitForTimeout(9000); expect(await v.page.getByTestId("ad-popup").count()).toBe(0);                          // not after a reload
    expect((await totals(ad.id)).views).toBe(1); expect(v.errors).toEqual([]); await v.ctx.close();
  });

  test("closes at once with Escape, and with its button, and a click on its button counts and goes to the page", async ({ browser }) => {
    test.setTimeout(120000);
    const ad = await makeAd({ headline: name("popup close"), format: "popup" });
    const one = await visit(browser, null); await one.page.goto("/about"); await expect(one.page.getByTestId("ad-popup")).toBeVisible({ timeout: 25000 });
    await one.page.keyboard.press("Escape"); await expect(one.page.getByTestId("ad-popup")).toHaveCount(0, { timeout: 3000 }); await one.ctx.close();
    const two = await visit(browser, null); await two.page.goto("/about"); await expect(two.page.getByTestId("ad-popup")).toBeVisible({ timeout: 25000 });
    await two.page.getByLabel("Close this message").click(); await expect(two.page.getByTestId("ad-popup")).toHaveCount(0, { timeout: 3000 }); await two.ctx.close();
    const three = await visit(browser, null); await three.page.goto("/about"); await expect(three.page.getByTestId("ad-popup")).toBeVisible({ timeout: 25000 });
    await three.page.getByTestId("ad-popup").getByTestId("ad-button").click(); await expect(three.page).toHaveURL(/\/platform$/);
    await expect.poll(async () => (await totals(ad.id)).clicks, { timeout: 15000 }).toBe(1); expect((await totals(ad.id)).views).toBe(3); await three.ctx.close();
  });

  test("never comes on a page for forms, payment, meetings or sign-in", async ({ browser }) => {
    test.setTimeout(180000);
    await makeAd({ headline: name("popup forbidden"), format: "popup" });
    for (const path of ["/login", "/get-started", "/contact", "/forgot-password", "/join"]) {
      const v = await visit(browser, null); await v.page.goto(path); await v.page.waitForTimeout(9500);
      expect(await v.page.getByTestId("ad-popup").count(), path).toBe(0); expect(await v.page.locator("[data-testid^=ad-slot]").count(), path).toBe(0); await v.ctx.close();
    }
    const a = await visit(browser, "admin"); await a.page.goto("/meetings"); await a.page.waitForTimeout(9500); expect(await a.page.getByTestId("ad-popup").count()).toBe(0); expect(await a.page.locator("[data-testid^=ad-slot]").count()).toBe(0); await a.ctx.close();
    const b = await visit(browser, "employer"); await b.page.goto("/dashboard/employer"); await b.page.waitForTimeout(9500); expect(await b.page.getByTestId("ad-popup").count()).toBe(0); await b.ctx.close();
  });

  test("waits while someone is typing, and comes only once they stop", async ({ browser }) => {
    test.setTimeout(120000);
    await makeAd({ headline: name("popup typing"), format: "popup" });
    const v = await visit(browser, null); await v.page.goto("/help");
    await v.page.evaluate(() => { const i = document.createElement("input"); i.id = "e2e-typing"; i.setAttribute("aria-label", "typing"); document.body.prepend(i); i.focus(); });
    await v.page.waitForTimeout(10500); expect(await v.page.getByTestId("ad-popup").count()).toBe(0);             // past the delay, still in a field
    await v.page.evaluate(() => (document.getElementById("e2e-typing") as HTMLInputElement).blur());
    await expect(v.page.getByTestId("ad-popup")).toBeVisible({ timeout: 25000 }); await v.ctx.close();
  });

  test("with reduced motion it does not slide", async ({ browser }) => {
    test.setTimeout(90000);
    await makeAd({ headline: name("popup calm"), format: "popup" });
    const v = await visit(browser, null, { reducedMotion: true }); await v.page.goto("/schools"); const popup = v.page.getByTestId("ad-popup"); await expect(popup).toBeVisible({ timeout: 25000 });
    expect(await popup.evaluate((e) => getComputedStyle(e).transitionDuration)).toMatch(/^0s$/); await v.ctx.close();
  });
});

test.describe("when the ad service fails", () => {
  test("a refused or broken list shows no ad, no space, no pop-up, and the page works", async ({ browser }) => {
    test.setTimeout(90000);
    await makeAd({ format: "both" });
    for (const mode of ["abort", "error", "junk"] as const) {
      const v = await visit(browser, null);
      await v.page.route("**/rest/v1/rpc/ads_public", (r) => (mode === "abort" ? r.abort("failed") : mode === "error" ? r.fulfill({ status: 500, json: { message: "boom" } }) : r.fulfill({ status: 200, json: { not: "a list" } })));
      await v.page.goto("/employers"); await expect(v.page.locator("h1").first()).toBeVisible();
      await v.page.waitForTimeout(8500);
      expect(await v.page.locator("[data-testid^=ad-slot]").count(), mode).toBe(0); expect(await v.page.getByTestId("ad-popup").count(), mode).toBe(0); expect(await v.page.locator("[data-ad-id]").count(), mode).toBe(0);
      await v.page.getByRole("link").first().click({ trial: true }); expect(v.errors, mode).toEqual([]); await v.ctx.close();
    }
  });
  test("a count that cannot be sent does not disturb the page: the ad still shows and the link still works", async ({ browser }) => {
    const ad = await makeAd({ topics: ["employers"] });
    const v = await visit(browser, null); await v.page.route("**/rest/v1/rpc/ad_count", (r) => r.abort("failed"));
    await v.page.goto("/employers"); await slotOf(v.page, "employers-end"); await expect(v.page.getByTestId(`ad-${ad.id}`)).toBeVisible({ timeout: 20000 });
    await v.page.getByTestId("ad-button").click(); await expect(v.page).toHaveURL(/\/platform$/); await v.page.waitForTimeout(1000);
    expect((await totals(ad.id))).toEqual({ views: 0, clicks: 0 }); expect(v.errors).toEqual([]); await v.ctx.close();
  });
  test("an ad that is not safe is never shown even if the service returns it", async ({ browser }) => {
    const v = await visit(browser, null);
    const row = { ad_id: "00000000-0000-0000-0000-0000000000aa", headline: "Not safe", line: "x", button_label: "Go", link: "javascript:alert(1)", image_url: null, image_alt: null, audience: "both", topics: [], placements: [], format: "both", priority: 100, status: "active", starts_at: null, ends_at: null, max_impressions: null, views: 0, clicks: 0 };
    await v.page.route("**/rest/v1/rpc/ads_public", (r) => r.fulfill({ status: 200, json: [row] }));
    await v.page.goto("/employers"); await v.page.waitForTimeout(8500);
    expect(await v.page.locator("a[href^='javascript']").count()).toBe(0); expect(await v.page.getByText("Not safe").count()).toBe(0); expect(await v.page.getByTestId("ad-popup").count()).toBe(0); await v.ctx.close();
  });
});

/**
 * In the real app: each public page announces its own title, description and canonical address as the visitor (or a search engine that runs scripts) arrives, and private
 * screens ask to stay out of search results.
 */
import { test, expect } from "@playwright/test";
import { PAGES, SITE } from "../src/lib/seo";

const meta = (page: import("@playwright/test").Page, sel: string, a: string) => page.locator(sel).first().getAttribute(a);

test.describe("search and share information", () => {
  for (const path of ["/", "/platform", "/employers", "/schools", "/about", "/privacy"]) {
    test(`${path} announces its own title, description and canonical address`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveTitle(PAGES[path].title);
      expect(await meta(page, 'meta[name="description"]', "content")).toBe(PAGES[path].description);
      expect(await meta(page, 'link[rel="canonical"]', "href")).toBe(`${SITE}${path === "/" ? "" : path}`);
      expect(await meta(page, 'meta[name="robots"]', "content")).toBe("index, follow");
    });
  }

  test("moving through the site changes the title with the page", async ({ page }) => {
    await page.goto("/");
    await page.goto("/employers");
    await expect(page).toHaveTitle(PAGES["/employers"].title);
    await page.goto("/schools");
    await expect(page).toHaveTitle(PAGES["/schools"].title);
  });

  test("the sign-in screen and a dashboard address ask not to be listed", async ({ page }) => {
    await page.goto("/dashboard/admin");
    await page.waitForURL(/\/login\b/);
    expect(await meta(page, 'meta[name="robots"]', "content")).toBe("noindex, nofollow");
  });

  test("nothing a visitor can read still says Skill Passport", async ({ page }) => {
    for (const path of ["/", "/platform", "/employers", "/schools", "/about"]) {
      await page.goto(path);
      const text = (await page.content()) + (await page.locator("body").innerText());
      expect(text, path).not.toMatch(/skill passport|mentor-gated/i);
    }
  });
});

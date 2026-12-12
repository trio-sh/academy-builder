/**
 * Site content as a visitor meets it: a published change shows on the page, an unsafe one never does, and nobody but an administrator sees the editor.
 * The published rows are supplied to the page by intercepting the read, so these tests never write to the live project.
 */
import { test, expect } from "@playwright/test";
import { textKey, linkKey, imageKey } from "../src/lib/siteContent";

const rows = (page: string, list: { key: string; kind: string; original: string; value: string }[]) =>
  list.map((r) => ({ page_path: page, content_key: r.key, kind: r.kind, original: r.original, value: r.value }));

test.describe("what visitors see", () => {
  test("a published change replaces the page's wording, and the editor is not offered", async ({ page }) => {
    await page.goto("/about");
    // the heading is made of runs of wording; change the first run
    const original = (await page.evaluate(() => { const w = document.createTreeWalker(document.querySelector("h1")!, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if ((n.nodeValue ?? "").trim()) return n.nodeValue!; return ""; })).trim();
    await page.route("**/rest/v1/site_content?*", (r) => r.fulfill({ json: rows("/about", [{ key: textKey(original), kind: "text", original, value: "Wording an administrator published" }]) }));
    await page.goto("/about");
    await expect(page.locator("h1").first()).toContainText("Wording an administrator published");
    expect(await page.getByTestId("cms-edit-toggle").count()).toBe(0);
    expect(await page.getByTestId("cms-bar").count()).toBe(0);
  });

  test("a published link change takes effect, and one that is unsafe never does", async ({ page }) => {
    await page.goto("/about");
    const href = (await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>("a[href^='/']")].find((e) => /\w/.test(e.textContent ?? ""))!.getAttribute("href")))!;
    await page.route("**/rest/v1/site_content?*", (r) => r.fulfill({ json: rows("/about", [{ key: linkKey(href), kind: "link", original: href, value: "mailto:hello@the3rdacademy.com?subject=Pilot" }]) }));
    await page.goto("/about");
    await expect(page.locator("a[href^='mailto:hello@the3rdacademy.com?subject=Pilot']").first()).toBeVisible();
    await page.unroute("**/rest/v1/site_content?*");
    await page.route("**/rest/v1/site_content?*", (r) => r.fulfill({ json: rows("/about", [{ key: linkKey(href), kind: "link", original: href, value: "javascript:alert(1)" }]) }));
    await page.goto("/about");
    expect(await page.locator("a[href^='javascript:']").count()).toBe(0);
  });

  test("a published image change takes effect, and an unsafe one never does", async ({ page }) => {
    await page.goto("/");
    const img = page.locator("img[src]").first();
    const src = await img.getAttribute("src");
    test.skip(!src, "no image on this page");
    await page.route("**/rest/v1/site_content?*", (r) => r.fulfill({ json: rows("/", [{ key: imageKey(src!), kind: "image", original: src!, value: "https://example.org/changed.jpg" }]) }));
    await page.goto("/");
    await expect(page.locator("img[src='https://example.org/changed.jpg']").first()).toBeAttached();
    await page.unroute("**/rest/v1/site_content?*");
    await page.route("**/rest/v1/site_content?*", (r) => r.fulfill({ json: rows("/", [{ key: imageKey(src!), kind: "image", original: src!, value: "data:image/png;base64,AAAA" }]) }));
    await page.goto("/");
    expect(await page.locator("img[src^='data:']").count()).toBe(0);
  });

  test("if the changes cannot be read, the page simply shows its own wording", async ({ page }) => {
    await page.route("**/rest/v1/site_content?*", (r) => r.fulfill({ status: 500, json: { message: "down" } }));
    await page.goto("/about");
    await expect(page.locator("h1").first()).toBeVisible();
    expect((await page.locator("h1").first().innerText()).length).toBeGreaterThan(3);
  });

  test("the dashboards and sign-in are never touched", async ({ page }) => {
    let asked = false;
    await page.route("**/rest/v1/site_content?*", (r) => { asked = true; return r.fulfill({ json: [] }); });
    await page.goto("/login");
    await expect(page).toHaveURL(/\/login/);
    expect(asked).toBe(false);
  });
});

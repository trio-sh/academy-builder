/**
 * Site content as an administrator uses it, on the live project: open a public page, change wording and hide a section as drafts, see the drafts only while editing, and discard them.
 * Nothing is published here: a test must not change what the public sees. (Publishing, reverting, restoring and who may do them are proved against the database in src/test/db/site-content.db.test.ts.)
 */
import { test, expect, type Page } from "@playwright/test";

const PAGE = "/about";
async function startEditing(page: Page) {
  await page.goto(PAGE);
  await expect(page.getByTestId("cms-edit-toggle")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("cms-edit-toggle").click();
  await expect(page.getByTestId("cms-bar")).toBeVisible();
}

/** a paragraph made of one run of wording (so one change replaces all of it), tagged for the tests */
async function tagSimpleParagraph(page: Page) {
  await page.evaluate(() => {
    const p = [...document.querySelectorAll("p")].find((e) => !e.closest("[data-cms-ignore]") && e.childNodes.length === 1 && e.firstChild!.nodeType === 3 && (e.textContent ?? "").trim().length > 40);
    p?.setAttribute("data-testid", "t-simple");
  });
  return page.getByTestId("t-simple");
}
/** a link on the page itself (not the editor's own), tagged for the tests */
async function tagPageLink(page: Page) {
  await page.evaluate(() => {
    const a = [...document.querySelectorAll<HTMLAnchorElement>("a[href^='/']")].find((e) => !e.closest("[data-cms-ignore], header, nav, footer") && /\w/.test(e.textContent ?? "") && e.getBoundingClientRect().width > 0);
    a?.setAttribute("data-testid", "t-link");
  });
  return page.getByTestId("t-link");
}
/** click inside an element, clear of the sticky header and the editor bar */
async function clickInside(page: Page, loc: ReturnType<Page["locator"]>, nearText = false) {
  await loc.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior }));
  await page.waitForTimeout(150);
  const pt = await loc.evaluate((el, near) => {
    const r = el.getBoundingClientRect(); const top = Math.max(r.top, 130), bottom = Math.min(r.bottom, innerHeight - 110);
    return { x: r.left + (near ? 14 : Math.min(24, r.width / 2)), y: near ? Math.min(Math.max(r.top + 12, 130), bottom - 4) : (top + bottom) / 2 };
  }, nearText);
  await page.mouse.click(pt.x, pt.y);
}
async function discardAll(page: Page) {
  const count = await page.getByTestId("cms-count").innerText();
  if (!count.startsWith("0 ")) { await page.getByTestId("cms-discard").click(); await expect(page.getByTestId("cms-count")).toHaveText(/^0 /); }
}

test.describe("editing a public page (administrator)", () => {
  test.beforeEach(async ({ page }) => { await startEditing(page); await discardAll(page); await page.getByTestId("cms-done").click(); });
  test.afterEach(async ({ page }) => { await startEditing(page); await discardAll(page); });

  test("an administrator can change wording as a draft; only the editor sees it, and discarding puts the page back", async ({ page }) => {
    await startEditing(page);
    const h = await tagSimpleParagraph(page);
    const original = (await h.innerText()).trim();
    await clickInside(page, h, true);
    await expect(page.getByTestId("cms-popover")).toBeVisible();
    await expect(page.getByTestId("cms-text")).not.toHaveValue("");
    await page.getByTestId("cms-text").fill("A line an administrator wrote");
    await page.getByTestId("cms-save").click();
    await expect(page.getByTestId("cms-count")).toHaveText(/^1 unpublished change$/);
    await expect(h).toHaveText("A line an administrator wrote");

    // not public: leaving edit mode shows visitors' view; a fresh visitor sees the original
    await page.getByTestId("cms-done").click();
    await expect(h).toHaveText(original);
    const visitor = await page.context().browser()!.newContext();
    const vp = await visitor.newPage(); await vp.goto(PAGE);
    await expect(vp.locator("p", { hasText: original }).first()).toBeVisible();
    expect(await vp.getByTestId("cms-edit-toggle").count()).toBe(0);
    await visitor.close();

    await startEditing(page);
    await expect(page.getByText("A line an administrator wrote")).toBeVisible();
    await discardAll(page);
    await expect(page.getByText("A line an administrator wrote")).toHaveCount(0);
    await expect(page.getByText(original)).toBeVisible();
  });

  test("wording the house rules forbid is refused, with a reason, and nothing is saved", async ({ page }) => {
    await startEditing(page);
    await clickInside(page, await tagSimpleParagraph(page), true);
    await page.getByTestId("cms-text").fill("Earn your Skill Passport");
    await page.getByTestId("cms-save").click();
    await expect(page.getByTestId("cms-error")).toContainText("not allowed");
    await page.getByTestId("cms-text").fill("A Behavioural Evidence Report");
    await page.getByTestId("cms-save").click();
    await expect(page.getByTestId("cms-error")).toContainText("Behavioral");
    await expect(page.getByTestId("cms-count")).toHaveText(/^0 /);
  });

  test("a link with an unsafe address is refused", async ({ page }) => {
    await startEditing(page);
    await clickInside(page, await tagPageLink(page));
    await page.getByTestId("cms-link").fill("javascript:alert(1)");
    await page.getByTestId("cms-save").click();
    await expect(page.getByTestId("cms-error")).toContainText("must start with");
    await expect(page).toHaveURL(new RegExp(PAGE));
    await expect(page.getByTestId("cms-count")).toHaveText(/^0 /);
  });

  test("a section can be hidden as a draft: dimmed to the editor, not hidden from visitors, and back when discarded", async ({ page }) => {
    await startEditing(page);
    const section = page.locator("section").nth(1);
    await clickInside(page, section);
    await page.getByTestId("cms-hide").check();
    await page.getByTestId("cms-save").click();
    await expect(page.getByTestId("cms-count")).toHaveText(/^1 /);
    await expect(section).toHaveAttribute("data-cms-hidden", "preview");
    // a draft is not what visitors see: leaving edit mode shows the section again
    await page.getByTestId("cms-done").click();
    await expect(section).not.toHaveAttribute("data-cms-hidden", /.+/);
    await expect(section).toBeVisible();
    await startEditing(page);
    await expect(section).toHaveAttribute("data-cms-hidden", "preview");
    await discardAll(page);
    await expect(section).not.toHaveAttribute("data-cms-hidden", /.+/);
  });

  test("clicking in edit mode does not follow links", async ({ page }) => {
    await startEditing(page);
    const link = await tagPageLink(page);
    const href = await link.getAttribute("href");
    await clickInside(page, link);
    await expect(page.getByTestId("cms-link")).toHaveValue(href!);   // the click reached that link, and opened it for editing
    await page.waitForTimeout(800);   // a followed link would have left the page by now
    await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
    await expect(page.getByTestId("cms-popover")).toBeVisible();
  });
});

test.describe("the site content desk (administrator)", () => {
  test("is in the menu and lists drafts, published changes and history", async ({ page }) => {
    await page.goto("/dashboard/admin/site-content");
    await expect(page.getByTestId("site-content-admin")).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole("heading", { name: /Unpublished drafts/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Published changes/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Site content" }).first()).toBeVisible();
  });
});

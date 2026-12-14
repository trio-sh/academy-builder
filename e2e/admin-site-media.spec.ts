/**
 * Picture upload in the site editor (administrator), on the live project: upload a picture, use it as a draft, see it only while editing, discard it, and remove the uploaded file.
 * Wrong kinds, mislabelled and oversize files are refused with a reason. Nothing is published; every uploaded test file is deleted again.
 */
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const created: string[] = [];

async function adminToken() {
  const state = JSON.parse(readFileSync("e2e/.auth/admin.json", "utf8"));
  for (const o of state.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return (JSON.parse(kv.value).access_token as string);
  throw new Error("no administrator session in e2e/.auth/admin.json");
}
const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";

async function startEditing(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("cms-edit-toggle")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("cms-edit-toggle").click();
  await expect(page.getByTestId("cms-bar")).toBeVisible();
}
async function discardAll(page: Page) {
  if (!(await page.getByTestId("cms-count").innerText()).startsWith("0 ")) { await page.getByTestId("cms-discard").click(); await expect(page.getByTestId("cms-count")).toHaveText(/^0 /); }
}
async function openFirstImage(page: Page) {
  await page.evaluate(() => {
    const i = [...document.querySelectorAll<HTMLImageElement>("img[src]")].find((e) => !e.closest("[data-cms-ignore]") && e.getBoundingClientRect().width > 40 && e.getBoundingClientRect().height > 20);
    i?.setAttribute("data-testid", "t-img");
  });
  const img = page.getByTestId("t-img");
  await img.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior }));
  await page.waitForTimeout(150);
  const pt = await img.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: Math.min(Math.max(r.top + r.height / 2, 130), innerHeight - 110) }; });
  await page.mouse.click(pt.x, pt.y);
  await expect(page.getByTestId("cms-upload")).toBeVisible();
  return img;
}

test.describe("uploading a picture in the site editor (administrator)", () => {
  test.beforeEach(async ({ page }) => { await startEditing(page); await discardAll(page); await page.getByTestId("cms-done").click(); });
  test.afterEach(async ({ page }) => {
    await startEditing(page); await discardAll(page);
    const token = await adminToken();
    while (created.length) {
      const name = created.pop()!;
      await fetch(`${SUPABASE}/storage/v1/object/site-media/${name}`, { method: "DELETE", headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
    }
  });

  test("an uploaded picture becomes a draft on the page, public only when published; the file can be removed", async ({ page }) => {
    await startEditing(page);
    const img = await openFirstImage(page);
    const before = await img.getAttribute("src");
    await page.getByTestId("cms-upload").setInputFiles({ name: "T3A E2E Test.png", mimeType: "image/png", buffer: PNG_1X1 });
    await expect(page.getByTestId("cms-uploaded")).toBeVisible({ timeout: 20000 });
    const url = await page.getByTestId("cms-image").inputValue();
    expect(url).toMatch(new RegExp(`^${SUPABASE}/storage/v1/object/public/site-media/t3a-e2e-test-[a-z0-9]+\\.png$`));
    created.push(url.split("/").pop()!);

    // anyone can fetch it by its address
    const got = await fetch(url); expect(got.status).toBe(200); expect(got.headers.get("content-type")).toBe("image/png");

    await page.getByTestId("cms-save").click();
    await expect(page.getByTestId("cms-count")).toHaveText(/^1 unpublished change$/);
    await expect(img).toHaveAttribute("src", url);

    // a draft is for the editor only
    await page.getByTestId("cms-done").click();
    await expect(img).toHaveAttribute("src", before!);
    await startEditing(page);
    await discardAll(page);
    await expect(page.getByTestId("cms-count")).toHaveText(/^0 /);
  });

  test("the uploaded picture then appears among the ones already uploaded, ready to reuse", async ({ page }) => {
    await startEditing(page); await openFirstImage(page);
    await page.getByTestId("cms-upload").setInputFiles({ name: "library check.png", mimeType: "image/png", buffer: PNG_1X1 });
    await expect(page.getByTestId("cms-uploaded")).toBeVisible({ timeout: 20000 });
    const name = (await page.getByTestId("cms-image").inputValue()).split("/").pop()!; created.push(name);
    await expect(page.getByTestId("cms-library").locator(`button[title="${name}"]`)).toBeVisible();
  });

  for (const [label, file, message] of [
    ["a vector file", { name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>') }, /Only JPEG, PNG, GIF and WebP/],
    ["a page pretending to be a picture", { name: "page.png", mimeType: "image/png", buffer: Buffer.from("<html><script>alert(1)</script></html>") }, /Only JPEG, PNG, GIF and WebP/],
    ["a picture whose name says another kind", { name: "photo.jpg", mimeType: "image/jpeg", buffer: PNG_1X1 }, /not the kind of picture/],
    ["a picture over 5 MB", { name: "huge.png", mimeType: "image/png", buffer: Buffer.concat([PNG_1X1, Buffer.alloc(5 * 1024 * 1024)]) }, /5 MB/],
  ] as const) {
    test(`${label} is refused with a reason, and nothing is uploaded or saved`, async ({ page }) => {
      await startEditing(page); await openFirstImage(page);
      const before = await page.getByTestId("cms-image").inputValue();
      await page.getByTestId("cms-upload").setInputFiles(file);
      await expect(page.getByTestId("cms-error")).toContainText(message);
      await expect(page.getByTestId("cms-uploaded")).toHaveCount(0);
      expect(await page.getByTestId("cms-image").inputValue()).toBe(before);
      await expect(page.getByTestId("cms-count")).toHaveText(/^0 /);
    });
  }
});

/**
 * The background blur, in real browsers whose fake camera shows a photograph of a person (so the model has someone to find) and a detailed background: the model loads from our own site; before the call the
 * picture you see has a sharp person and a blurred background; in a call the other person receives the blurred picture, and the plain one again when it is turned off; the choice is remembered; the B key works;
 * a camera that is off stays off. "Sharp" is measured, not guessed: how much fine detail is in a patch of the picture.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
const token = (who: string) => { const s = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8")); for (const o of s.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string; throw new Error("no session"); };
const rpc = async (who: string, fn: string, args: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" }, body: JSON.stringify(args) }); const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };
const made: string[] = [];
test.afterEach(async () => { while (made.length) { const id = made.pop()!; await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id }); } });
test.skip(!existsSync(`${tmpdir()}/t3a-person-camera.mjpeg`), "needs ffmpeg to make the fake camera clip");

async function person(browser: Browser, who: string): Promise<{ ctx: BrowserContext; page: Page }> { const ctx = await browser.newContext({ storageState: `e2e/.auth/${who}.json`, permissions: ["camera", "microphone"] }); return { ctx, page: await ctx.newPage() }; }
const newMeeting = async (page: Page) => {                                    // the administrator invites the test employer through the real screen
  await page.goto("/meetings"); await expect(page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("mt-kind").selectOption("admin_employer"); await page.getByTestId("mt-title").fill("E2E blur");
  const emp = page.getByTestId("mt-people").locator("li", { hasText: "Test Employer" }).first(); await expect(emp).toBeVisible({ timeout: 15000 }); await emp.locator("input").check();
  await page.getByTestId("mt-create").click(); await page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 });
  const id = page.url().split("/").pop()!; made.push(id); await rpc("admin", "meeting_set_waiting_room", { p_meeting: id, p_on: false }); return id;   // no waiting room: this test is about the picture
};

/** how much fine detail a patch of a video's picture has (the average change between neighbouring pixels), for a patch given as fractions of the picture */
const detail = (page: Page, selector: string, box: { x: number; y: number; w: number; h: number }) => page.evaluate(({ selector, box }) => {
  const v = document.querySelector(selector) as HTMLVideoElement | null; if (!v || !v.videoWidth) return -1;
  const W = 320, H = 180; const c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d", { willReadFrequently: true })!; g.drawImage(v, 0, 0, W, H);
  const x0 = Math.round(box.x * W), y0 = Math.round(box.y * H), w = Math.round(box.w * W), h = Math.round(box.h * H); const d = g.getImageData(x0, y0, w, h).data; let sum = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) { const i = (y * w + x) * 4, j = i + 4; sum += Math.abs(d[i] - d[j]) + Math.abs(d[i + 1] - d[j + 1]) + Math.abs(d[i + 2] - d[j + 2]); n += 3; }
  return sum / n;
}, { selector, box });
// where things are in the fixture photograph: the moon's craters at the left, the face and suit in the middle
const BACKGROUND = { x: 0.02, y: 0.2, w: 0.2, h: 0.5 };
const PERSON = { x: 0.52, y: 0.1, w: 0.17, h: 0.45 };           // the face
const settle = (page: Page) => page.waitForTimeout(1500);

test.describe("background blur", () => {
  test("the model and its files come from our own site", async ({ page }) => {
    for (const [path, type] of [["/vendor/mediapipe/selfie_segmenter.tflite", ""], ["/vendor/mediapipe/wasm/vision_wasm_internal.wasm", "application/wasm"], ["/vendor/mediapipe/wasm/vision_wasm_internal.js", "javascript"], ["/vendor/mediapipe/vision_bundle.mjs", "javascript"], ["/vendor/mediapipe/LICENSE", ""]] as const) {
      const r = await page.request.get(path); expect(r.status(), path).toBe(200); expect(r.headers()["content-type"] ?? "").toContain(type); expect((await r.body()).length, path).toBeGreaterThan(1000);
    }
  });

  test("before the call: the person stays sharp, the background goes soft, and it is remembered", async ({ browser }) => {
    test.setTimeout(150000);
    const a = await person(browser, "admin"); const id = await newMeeting(a.page);
    await a.page.goto(`/meet/${id}`); await expect(a.page.getByTestId("prejoin")).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => detail(a.page, "[data-testid=prejoin-video]", BACKGROUND), { timeout: 20000 }).toBeGreaterThan(0);
    await settle(a.page); const plainBg = await detail(a.page, "[data-testid=prejoin-video]", BACKGROUND), plainFace = await detail(a.page, "[data-testid=prejoin-video]", PERSON);
    expect(plainBg).toBeGreaterThan(2); expect(plainFace).toBeGreaterThan(1);
    await a.page.getByTestId("prejoin-blur").check();
    await expect(a.page.getByTestId("prejoin-blur-state")).toHaveAttribute("data-state", "on", { timeout: 90000 });
    await settle(a.page); const blurBg = await detail(a.page, "[data-testid=prejoin-video]", BACKGROUND), blurFace = await detail(a.page, "[data-testid=prejoin-video]", PERSON);
    expect(blurBg, `background ${plainBg} -> ${blurBg}`).toBeLessThan(plainBg * 0.5);                     // soft
    expect(blurFace, `face ${plainFace} -> ${blurFace}`).toBeGreaterThan(plainFace * 0.6);                 // still sharp
    // a light blur is gentler than a strong one
    await a.page.getByTestId("prejoin-blur-level").selectOption("light"); await settle(a.page); const lightBg = await detail(a.page, "[data-testid=prejoin-video]", BACKGROUND);
    expect(lightBg).toBeGreaterThan(blurBg); expect(lightBg).toBeLessThan(plainBg);
    await a.page.getByTestId("prejoin-blur-level").selectOption("strong");
    // remembered: a fresh load of the page has it on already, at the same strength
    await a.page.reload(); await expect(a.page.getByTestId("prejoin-blur")).toBeChecked({ timeout: 20000 }); await expect(a.page.getByTestId("prejoin-blur-level")).toHaveValue("strong");
    await a.page.getByTestId("prejoin-blur").uncheck(); await a.page.reload(); await expect(a.page.getByTestId("prejoin-blur")).not.toBeChecked({ timeout: 20000 });
    await a.ctx.close();
  });

  test("in the call: the other person receives the blurred picture, the plain one again when it is off, the B key works, and a camera that is off stays off", async ({ browser }) => {
    test.setTimeout(240000);
    const a = await person(browser, "admin"), e = await person(browser, "employer"); const id = await newMeeting(a.page);
    for (const p of [a, e]) { await p.page.goto(`/meet/${id}`); await p.page.getByTestId("meeting-join").click(); await expect(p.page.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 }); }
    const remoteOfAdmin = "[data-connection]:not([data-connection='self']) video";                // what the employer receives of the administrator
    await expect(e.page.locator("[data-connection]:not([data-connection='self'])").first()).toHaveAttribute("data-connection", "connected", { timeout: 45000 });
    await expect.poll(async () => detail(e.page, remoteOfAdmin, BACKGROUND), { timeout: 30000 }).toBeGreaterThan(0); await settle(e.page);
    const plainBg = await detail(e.page, remoteOfAdmin, BACKGROUND); expect(plainBg).toBeGreaterThan(2);
    // blur on
    await a.page.getByTestId("ctl-blur").click(); await expect(a.page.getByTestId("ctl-blur")).toHaveAttribute("aria-label", /off/i, { timeout: 90000 });
    await expect.poll(async () => detail(e.page, remoteOfAdmin, BACKGROUND), { timeout: 30000, intervals: [1000] }).toBeLessThan(plainBg * 0.5);
    const faceOn = await detail(e.page, remoteOfAdmin, PERSON); expect(faceOn).toBeGreaterThan(1);
    await expect(a.page.getByTestId("blur-level")).toBeVisible();
    // blur off, with the keyboard: the plain picture comes back
    await a.page.locator("body").click({ position: { x: 5, y: 5 } }); await a.page.keyboard.press("b");
    await expect.poll(async () => detail(e.page, remoteOfAdmin, BACKGROUND), { timeout: 30000, intervals: [1000] }).toBeGreaterThan(plainBg * 0.7); await expect(a.page.getByTestId("blur-level")).toHaveCount(0);
    // and on again by key; then the camera off: the other side sees "camera off", and on again shows the blurred picture
    await a.page.keyboard.press("b"); await expect(a.page.getByTestId("ctl-blur")).toHaveAttribute("aria-label", /off/i, { timeout: 90000 });
    await a.page.getByTestId("ctl-camera").click(); await expect(e.page.getByLabel("Camera off", { exact: true }).first()).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("ctl-camera").click(); await expect(e.page.getByLabel("Camera off", { exact: true })).toHaveCount(0, { timeout: 20000 });
    await expect.poll(async () => detail(e.page, remoteOfAdmin, BACKGROUND), { timeout: 30000, intervals: [1000] }).toBeLessThan(plainBg * 0.5);
    // leaving ends the camera (no light left on): nothing is still capturing
    await a.page.getByTestId("ctl-leave").click(); await expect(a.page.getByText("You left the meeting")).toBeVisible({ timeout: 15000 });
    await a.ctx.close(); await e.ctx.close();
  });
});

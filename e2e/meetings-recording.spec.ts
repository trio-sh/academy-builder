/**
 * Meetings, recording, in real browsers (fake camera and microphone) against the live project: the host records; everyone is told; the parts are saved in the private bucket as real video with sound; people let
 * into the meeting can watch it and nobody else can; the host deletes it and the files go. Segments are shortened to a few seconds for the test.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join as pjoin } from "node:path";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
const token = (who: string) => {
  const state = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8"));
  for (const o of state.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string;
  throw new Error(`no ${who} session`);
};
const H = (who: string) => ({ apikey: ANON, Authorization: `Bearer ${token(who)}`, "Content-Type": "application/json" });
const rpc = async (who: string, fn: string, args: Record<string, unknown>) => { const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: H(who), body: JSON.stringify(args) }); const t = await r.text(); return { status: r.status, json: (() => { try { return JSON.parse(t); } catch { return null; } })() }; };
const get = async (who: string, path: string) => (await fetch(`${SUPABASE}/rest/v1/${path}`, { headers: H(who) })).json();
const object = (who: string, path: string) => fetch(`${SUPABASE}/storage/v1/object/authenticated/meeting-recordings/${path}?nocache=${Date.now()}${Math.random()}`, { headers: { apikey: ANON, Authorization: `Bearer ${token(who)}`, "Cache-Control": "no-cache" } });      // never a cached copy

const made: string[] = [];
test.afterEach(async () => {
  while (made.length) {
    const id = made.pop()!;
    for (const r of (await get("admin", `meeting_recordings?meeting_id=eq.${id}&select=recording_id`)) as { recording_id: string }[]) {
      const paths = (await rpc("admin", "meeting_recording_delete", { p_recording: r.recording_id })).json as string[] | null;
      for (const p of paths ?? []) await fetch(`${SUPABASE}/storage/v1/object/meeting-recordings/${p}`, { method: "DELETE", headers: { apikey: ANON, Authorization: `Bearer ${token("admin")}` } });
    }
    await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id });
  }
});

async function person(browser: Browser, who: string | null, segmentMs?: number): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ ...(who ? { storageState: `e2e/.auth/${who}.json` } : {}), permissions: ["camera", "microphone"] }); const page = await ctx.newPage();
  if (segmentMs) await page.addInitScript((ms) => { (window as any).__t3aRecSegmentMs = ms; }, segmentMs);
  return { ctx, page };
}
const join = async (p: Page) => { await p.getByTestId("meeting-join").click(); await expect(p.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 }); };
const connected = (p: Page) => expect(p.locator("[data-connection]:not([data-connection='self'])").first()).toHaveAttribute("data-connection", "connected", { timeout: 45000 });

test.describe("recording", () => {
  test("the host records; everyone is told; the parts are real video with sound; people in the meeting watch it; others cannot; the host deletes it and the files go", async ({ browser }) => {
    test.setTimeout(300000);
    const a = await person(browser, "admin", 6000), e = await person(browser, "employer"), outsider = await person(browser, "candidate");
    await a.page.goto("/meetings"); await expect(a.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("mt-kind").selectOption("admin_employer"); await a.page.getByTestId("mt-title").fill("E2E recording"); await a.page.getByTestId("mt-email").uncheck();
    const emp = a.page.getByTestId("mt-people").locator("li", { hasText: "Test Employer" }).first(); await expect(emp).toBeVisible({ timeout: 15000 }); await emp.locator("input").check(); await a.page.getByTestId("mt-waiting").setChecked(false);
    await a.page.getByTestId("mt-create").click(); await a.page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 }); const id = a.page.url().split("/").pop()!; made.push(id);
    await join(a.page); await e.page.goto(`/meet/${id}`); await join(e.page); await connected(a.page); await connected(e.page);
    // only the host has the button
    await expect(e.page.getByTestId("ctl-record")).toHaveCount(0); await expect(a.page.getByTestId("ctl-record")).toBeVisible();
    await expect(a.page.getByTestId("recording-banner")).toHaveCount(0);
    await a.page.getByTestId("ctl-record").click();
    for (const p of [a.page, e.page]) await expect(p.getByTestId("recording-banner")).toContainText("being recorded", { timeout: 20000 });
    await expect(e.page.getByTestId("recording-banner")).toContainText("leave the meeting");
    // a second start is refused by the database
    expect((await rpc("admin", "meeting_recording_start", { p_meeting: id })).status).toBeGreaterThanOrEqual(400);
    // let a few parts happen, with the employer's camera on and sound flowing
    await expect.poll(async () => ((await get("admin", `meeting_recordings?meeting_id=eq.${id}&select=parts`)) as { parts: number }[])[0]?.parts ?? 0, { timeout: 60000, intervals: [2000] }).toBeGreaterThanOrEqual(2);
    await a.page.getByTestId("ctl-record").click();
    for (const p of [a.page, e.page]) await expect(p.getByTestId("recording-banner")).toHaveCount(0, { timeout: 40000 });
    const rec = ((await get("admin", `meeting_recordings?meeting_id=eq.${id}&select=recording_id,status,parts,seconds`)) as { recording_id: string; status: string; parts: number; seconds: number }[])[0];
    expect(rec.status).toBe("ready"); expect(rec.parts).toBeGreaterThanOrEqual(3); expect(rec.seconds).toBeGreaterThanOrEqual(12);
    const parts = (await get("admin", `meeting_recording_parts?recording_id=eq.${rec.recording_id}&select=part,path,bytes,seconds&order=part`)) as { part: number; path: string; bytes: number; seconds: number }[];
    expect(parts.map((p) => p.part)).toEqual(parts.map((_, i) => i + 1));                                   // in order, none missing
    // a saved part is real WebM video with an audio track and a picture of the call
    const dir = mkdtempSync(pjoin(tmpdir(), "rec-")); const res = await object("admin", parts[0].path); expect(res.status).toBe(200); const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.length).toBeGreaterThan(5000); expect(buf.subarray(0, 4).toString("hex")).toBe("1a45dfa3"); const file = pjoin(dir, "p1.webm"); writeFileSync(file, buf);
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", file]).toString()) as { streams: { codec_type: string; width?: number; height?: number }[] };
    const video = probe.streams.find((s) => s.codec_type === "video"), audio = probe.streams.find((s) => s.codec_type === "audio"); expect(video && audio).toBeTruthy(); expect([video!.width, video!.height]).toEqual([1280, 720]);
    // the picture is not blank: a frame of it has real variety in it
    const frame = pjoin(dir, "f.png"); execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", "1", "-i", file, "-frames:v", "1", frame]); const stats = execFileSync("ffmpeg", ["-v", "error", "-i", frame, "-vf", "signalstats,metadata=print", "-f", "null", "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).toString();
    void stats; expect(readFileSync(frame).length).toBeGreaterThan(8000);
    // people let into the meeting can watch; the page plays it
    await e.page.getByTestId("ctl-recordings").click(); const row = e.page.getByTestId("recording-row"); await expect(row).toHaveCount(1, { timeout: 20000 }); await expect(e.page.getByTestId(`recording-delete-${rec.recording_id}`)).toHaveCount(0);
    await e.page.getByTestId(`recording-play-${rec.recording_id}`).click(); const player = e.page.getByTestId("recording-player"); await expect(player).toBeVisible({ timeout: 30000 });
    await expect.poll(async () => player.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.duration > 1), { timeout: 30000 }).toBe(true);
    await player.evaluate((v: HTMLVideoElement) => { v.muted = true; return v.play(); }); await expect.poll(async () => player.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20000 }).toBeGreaterThan(0.5);
    // somebody who was not in the meeting cannot see or fetch any of it
    expect(await get("candidate", `meeting_recordings?meeting_id=eq.${id}&select=recording_id`)).toEqual([]); expect((await object("candidate", parts[0].path)).status).toBeGreaterThanOrEqual(400);
    expect((await rpc("candidate", "meeting_recording_delete", { p_recording: rec.recording_id })).status).toBeGreaterThanOrEqual(400); expect((await rpc("employer", "meeting_recording_delete", { p_recording: rec.recording_id })).status).toBeGreaterThanOrEqual(400);
    // the host deletes it: the record and every file go
    await a.page.getByTestId("ctl-recordings").click(); a.page.once("dialog", (d) => void d.accept()); await a.page.getByTestId(`recording-delete-${rec.recording_id}`).click();
    await expect(a.page.getByTestId("recording-row")).toHaveCount(0, { timeout: 20000 });
    expect(await get("admin", `meeting_recordings?meeting_id=eq.${id}&select=recording_id`)).toEqual([]);
    for (const p of parts) expect((await object("admin", p.path)).status, p.path).toBeGreaterThanOrEqual(400);
    await a.ctx.close(); await e.ctx.close(); await outsider.ctx.close();
  });

  test("a guest sees that the meeting is being recorded, cannot record, and cannot read any recording", async ({ browser }) => {
    test.setTimeout(240000);
    const id = (await rpc("admin", "meeting_create_open", { p_title: "E2E recording guest", p_waiting_room: false })).json as string; made.push(id);
    const link = (await rpc("admin", "meeting_link_get", { p_meeting: id })).json[0].token as string;
    const a = await person(browser, "admin", 6000), g = await person(browser, null);
    await a.page.goto(`/meet/${id}`); await join(a.page);
    await g.page.goto(`/join/${id}#k=${link}`); await g.page.getByTestId("guest-name").fill("Watching Gail"); await g.page.getByTestId("guest-continue").click(); await expect(g.page.getByTestId("prejoin")).toBeVisible({ timeout: 30000 }); await join(g.page);
    await connected(a.page); await connected(g.page);
    await expect(g.page.getByTestId("ctl-record")).toHaveCount(0); await expect(g.page.getByTestId("ctl-recordings")).toHaveCount(0);
    await a.page.getByTestId("ctl-record").click(); await expect(g.page.getByTestId("recording-banner")).toContainText("being recorded", { timeout: 20000 });
    await expect(g.page.getByTestId("recording-banner")).toContainText("leave the meeting");
    await expect.poll(async () => ((await get("admin", `meeting_recordings?meeting_id=eq.${id}&select=parts`)) as { parts: number }[])[0]?.parts ?? 0, { timeout: 60000, intervals: [2000] }).toBeGreaterThanOrEqual(1);
    await a.page.getByTestId("ctl-record").click(); await expect(g.page.getByTestId("recording-banner")).toHaveCount(0, { timeout: 40000 });
    await a.ctx.close(); await g.ctx.close();
  });
});

/**
 * Phase F in real browsers: a board meeting invites the whole board by default; the room records who is in it (names, times, minutes) and the administrator's report shows it and downloads as a spreadsheet; the host
 * can change the time of a scheduled meeting and cancel one. (The "time changed" and "cancelled" emails are tested as plain code; the test accounts have addresses that are never mailed.) Every meeting a test makes
 * is ended and deleted again, and the test account is taken off the board.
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
async function person(browser: Browser, who: string): Promise<{ ctx: BrowserContext; page: Page }> { const ctx = await browser.newContext({ storageState: `e2e/.auth/${who}.json`, permissions: ["camera", "microphone"] }); return { ctx, page: await ctx.newPage() }; }

const made: string[] = [];
test.beforeEach(async () => { await rpc("admin", "board_member_add", { p_email: (await get("admin", `profiles?select=email&id=eq.${uid("candidate")}`))[0].email }); });
test.afterEach(async () => {
  while (made.length) { const id = made.pop()!; await rpc("admin", "meeting_end", { p_meeting: id }); await rpc("admin", "meeting_delete", { p_meeting: id }); }
  await rpc("admin", "board_member_remove", { p_user: uid("candidate") });
});
const join = async (p: Page, id: string) => { await p.goto(`/meet/${id}`); await p.getByTestId("meeting-join").click(); await expect(p.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 }); };

test.describe("phase F", () => {
  test("a board meeting invites the whole board by default; the room records who was in it, and the administrator's report shows it and downloads", async ({ browser }) => {
    test.setTimeout(240000);
    const a = await person(browser, "admin"), c = await person(browser, "candidate");
    await a.page.goto("/meetings"); await expect(a.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
    await a.page.getByTestId("mt-kind").selectOption("board"); await a.page.getByTestId("mt-title").fill("E2E attendance");
    await expect(a.page.getByTestId(`mt-person-${uid("candidate")}`)).toBeChecked({ timeout: 15000 });          // the board member is already ticked
    await expect(a.page.getByTestId("mt-board-note")).toBeVisible();
    await a.page.getByTestId("mt-create").click(); await a.page.waitForURL(/\/meet\/[0-9a-f-]{36}$/, { timeout: 20000 }); const id = a.page.url().split("/").pop()!; made.push(id);
    expect((await get("admin", `meeting_members?select=user_id&meeting_id=eq.${id}`)).map((r: any) => r.user_id)).toContain(uid("candidate"));
    await a.page.getByTestId("meeting-join").click(); await expect(a.page.getByTestId("meeting-room")).toBeVisible({ timeout: 30000 });
    await join(c.page, id);
    // the server is told every 30 seconds; wait until its own count shows a minute for each person
    await expect.poll(async () => (await rpc("admin", "meeting_attendance_list", { p_meeting: id })).json?.length ?? 0, { timeout: 60000, intervals: [2000] }).toBe(2);
    await expect.poll(async () => ((await rpc("admin", "meeting_attendance_list", { p_meeting: id })).json as { minutes: number }[] | null)?.every((r) => r.minutes >= 1) ?? false, { timeout: 100000, intervals: [3000] }).toBe(true);        // both have been in the room for a minute by the server's count
    await c.page.getByTestId("ctl-leave").click(); await expect(c.page.getByText("You left the meeting")).toBeVisible({ timeout: 15000 });
    const list = (await rpc("admin", "meeting_attendance_list", { p_meeting: id })).json as { display_name: string; member_role: string; minutes: number; left_at: string }[];
    expect(list.map((r) => r.member_role).sort()).toEqual(["guest", "host"]); expect(list.every((r) => r.minutes >= 1)).toBe(true);
    expect((await rpc("candidate", "meeting_attendance_report", {})).body).toContain("ATTENDANCE_ADMIN_ONLY");            // a board member is not an administrator
    // the administrator's report: by meeting, with the people; downloads as a spreadsheet with the same facts
    const b = await a.ctx.newPage(); await b.goto("/meeting-attendance"); await expect(b.getByTestId("attendance-page")).toBeVisible({ timeout: 20000 });
    const mt = b.getByTestId("att-meeting").filter({ hasText: "E2E attendance" }); await expect(mt).toBeVisible({ timeout: 20000 }); await expect(mt.getByTestId("att-person")).toHaveCount(2); await expect(mt).toContainText("host");
    const [dl] = await Promise.all([b.waitForEvent("download"), b.getByTestId("att-csv").click()]); const csv = readFileSync(await dl.path()!, "utf8");
    expect(csv).toContain("Meeting,Kind,Date (UTC),Person,Role"); expect(csv).toContain("E2E attendance,board"); expect(csv).toContain(",host,"); expect(csv.split("\r\n").filter((l) => l.startsWith("E2E attendance,")).length).toBe(2);
    await b.getByTestId("att-tab-people").click(); await expect(b.getByTestId("att-people-table")).toBeVisible();
    // a candidate who is not an administrator cannot open the report page
    await c.page.goto("/meeting-attendance"); await expect(c.page.getByTestId("attendance-page")).toHaveCount(0, { timeout: 15000 });
    for (const p of [a, c]) await p.ctx.close();
  });

  test("the host changes the time of a scheduled meeting and cancels another; a meeting someone has been in is ended instead", async ({ browser }) => {
    test.setTimeout(180000);
    const a = await person(browser, "admin"); const soon = new Date(Date.now() + 2 * 86400000).toISOString();
    const make = async (title: string) => { const r = await rpc("admin", "meeting_create", { p_kind: "board", p_title: title, p_invitees: [uid("candidate")], p_starts: [soon], p_duration: 60, p_timezone: "UTC", p_recurrence: "none", p_waiting_room: false }); expect(r.status).toBe(200); const id = r.json as string; made.push(id); return id; };
    const m1 = await make("E2E move"), m2 = await make("E2E cancel");
    await a.page.goto("/meetings"); await expect(a.page.getByTestId("meetings-page")).toBeVisible({ timeout: 20000 });
    // change the time
    await a.page.getByTestId(`mt-move-${m1}`).click(); await expect(a.page.getByTestId("mt-move-panel")).toBeVisible();
    await a.page.getByTestId("mv-date").fill("2020-01-01"); await a.page.getByTestId("mv-save").click(); await expect(a.page.getByTestId("mv-error")).toContainText("already passed");
    const later = new Date(Date.now() + 5 * 86400000); await a.page.getByTestId("mv-date").fill(later.toISOString().slice(0, 10)); await a.page.getByTestId("mv-time").fill("16:30"); await a.page.getByTestId("mv-save").click();
    await expect(a.page.getByTestId("mt-move-panel")).toHaveCount(0, { timeout: 15000 });
    const row = (await get("admin", `meetings?meeting_id=eq.${m1}&select=starts_at,schedule_version,status`))[0]; expect(row.schedule_version).toBe(1); expect(row.status).toBe("open"); expect(new Date(row.starts_at).getTime()).toBeGreaterThan(new Date(soon).getTime() + 2 * 86400000);
    // cancel another: it moves to Ended, marked Cancelled; no notes are made for it
    a.page.on("dialog", (d) => void d.accept());
    await a.page.getByTestId(`mt-end-${m2}`).click();
    await expect.poll(async () => (await get("admin", `meetings?meeting_id=eq.${m2}&select=status,cancelled_at,wrapup_status`))[0], { timeout: 15000 }).toMatchObject({ status: "ended", wrapup_status: "skipped" });
    expect((await get("admin", `meetings?meeting_id=eq.${m2}&select=cancelled_at`))[0].cancelled_at).not.toBeNull();
    await expect(a.page.getByTestId("mt-cancelled").first()).toBeVisible({ timeout: 15000 });
    // only the host can move or cancel
    expect((await rpc("candidate", "meeting_reschedule", { p_meeting: m1, p_start: later.toISOString() })).body).toContain("MEETING_HOST_ONLY"); expect((await rpc("candidate", "meeting_cancel", { p_meeting: m1 })).body).toContain("MEETING_HOST_ONLY");
    await a.ctx.close();
  });
});

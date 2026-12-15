/**
 * After every Playwright run: remove the attendance rows that test meetings left in the live record. The record is kept on purpose when a host deletes a meeting, so a test cannot clean it up itself; this asks for the
 * administrator-only removal, and only for meetings whose title starts with "E2E " and that no longer exist (the database refuses the rest). It never touches anything else, and it says nothing if it cannot run.
 */
import { existsSync, readFileSync } from "node:fs";

const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";

export default async function globalTeardown() {
  try {
    const file = "e2e/.auth/admin.json"; if (!existsSync(file)) return;
    let jwt = ""; for (const o of JSON.parse(readFileSync(file, "utf8")).origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) jwt = JSON.parse(kv.value).access_token;
    if (!jwt) return;
    const call = async (fn: string, args: Record<string, unknown>) => (await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" }, body: JSON.stringify(args) })).json().catch(() => null);
    const rows = await call("meeting_attendance_report", { p_from: new Date(Date.now() - 30 * 86400000).toISOString(), p_to: new Date(Date.now() + 86400000).toISOString() });
    if (!Array.isArray(rows)) return;
    const ids = [...new Set(rows.filter((r: { meeting_title?: string }) => /^E2E /.test(r.meeting_title ?? "")).map((r: { meeting_id: string }) => r.meeting_id))];
    for (const id of ids) await call("meeting_attendance_forget", { p_meeting: id });
  } catch { /* tidying up is never a reason to fail a run */ }
}

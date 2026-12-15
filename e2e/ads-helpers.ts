/**
 * Shared helpers for the ads browser tests. They run against the live project with the fixture accounts. Every ad a test makes is named "E2E ADS ..." and removed again,
 * and a sweep at the start and end removes any left behind by a run that was cut off. Nothing here touches a real person's data.
 */
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

export const SUPABASE = process.env.VITE_SUPABASE_URL ?? "https://tnjyywtulpdyackmwnca.supabase.co";
export const ANON = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_4B9I2p0hFbDzJeLxVthbMQ_5C59i2oV";
export type Who = "admin" | "employer" | "candidate" | "anon";
export const PREFIX = "E2E ADS";

export const token = (who: Exclude<Who, "anon">) => {
  const state = JSON.parse(readFileSync(`e2e/.auth/${who}.json`, "utf8"));
  for (const o of state.origins ?? []) for (const kv of o.localStorage ?? []) if (/auth-token$/.test(kv.name)) return JSON.parse(kv.value).access_token as string;
  throw new Error(`no ${who} session`);
};
const H = (who: Who) => ({ apikey: ANON, Authorization: `Bearer ${who === "anon" ? ANON : token(who)}`, "Content-Type": "application/json" });
export const rpc = async (who: Who, fn: string, args: Record<string, unknown> = {}) => {
  const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: H(who), body: JSON.stringify(args) }); const t = await r.text();
  return { status: r.status, json: (() => { try { return JSON.parse(t); } catch { return t; } })() };
};
export const get = async (who: Who, path: string) => (await fetch(`${SUPABASE}/rest/v1/${path}`, { headers: H(who) })).json();

let seq = 0;
const run = Math.random().toString(36).slice(2, 6);
export const name = (what: string) => `${PREFIX} ${run}${++seq} ${what}`.slice(0, 70);

export const made: string[] = [];
const base = { line: "A short line for the browser test.", button_label: "Go and see", link: "/platform", audience: "both", topics: [], placements: [], format: "inline", priority: 50, status: "active" };
/** make an ad as the administrator; it is removed by cleanup() */
export async function makeAd(over: Record<string, unknown> = {}): Promise<{ id: string; headline: string }> {
  const headline = (over.headline as string) ?? name("ad");
  const r = await rpc("admin", "ad_save", { p: { ...base, ...over, headline } });
  if (r.status !== 200) throw new Error(`could not make an ad: ${JSON.stringify(r.json)}`);
  made.push(r.json as string); return { id: r.json as string, headline };
}
export async function cleanup() {
  while (made.length) await rpc("admin", "ad_delete", { p_ad: made.pop() });
  // anything left by a run that was cut off
  const left = (await get("admin", `ads?headline=like.${encodeURIComponent(PREFIX + "%")}&select=ad_id`)) as { ad_id: string }[];
  for (const a of Array.isArray(left) ? left : []) await rpc("admin", "ad_delete", { p_ad: a.ad_id });
}
/** the ads system must not have another ad live, or a test cannot know which ad a page should show */
export async function onlyOurAdsAreLive() {
  const live = (await rpc("anon", "ads_public")).json as { headline: string }[];
  const others = live.filter((a) => !a.headline.startsWith(PREFIX));
  expect(others.map((a) => a.headline), "another ad is live; pause it before running the ads browser tests").toEqual([]);
}
/** the totals of one ad, as the administrator reads them */
export async function totals(id: string): Promise<{ views: number; clicks: number }> {
  const t = ((await rpc("admin", "ad_totals")).json as { ad_id: string; views: number; clicks: number }[]).find((x) => x.ad_id === id);
  return { views: Number(t?.views ?? 0), clicks: Number(t?.clicks ?? 0) };
}

/** a fresh browser session (so a fresh visit: nothing remembered, the pop-up not yet used), signed in as someone or not */
export async function visit(browser: Browser, who: Exclude<Who, "anon"> | null, opts: { reducedMotion?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page; errors: string[] }> {
  const ctx = await browser.newContext({ ...(who ? { storageState: `e2e/.auth/${who}.json` } : {}), ...(opts.reducedMotion ? { reducedMotion: "reduce" as const } : {}) });
  const page = await ctx.newPage(); const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
}
/** scroll the page's reserved space into view, as a reader would, so its view counts */
export async function slotOf(page: Page, placement: string) {
  const slot = page.getByTestId(`ad-slot-${placement}`);
  await slot.waitFor({ state: "attached", timeout: 20000 }); await slot.scrollIntoViewIfNeeded();
  return slot;
}

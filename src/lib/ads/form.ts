/**
 * The administrator's ad form, as plain functions: what is wrong with it (the same rules the database enforces, so a mistake is explained before anything is sent), how it becomes the
 * saved record and back, how the counts are totalled, and where an ad stands today (live, scheduled, ended, over its cap, paused, draft).
 */
import { adWordingOk, isSafeAdImage, isSafeAdLink } from "./link";
import { PLACEMENTS, TOPICS, type Audience, type Format } from "./topics";

export interface AdForm {
  ad_id?: string;
  headline: string; line: string; button_label: string; link: string; image_url: string; image_alt: string;
  audience: Audience; topics: string[]; placements: string[]; format: Format; priority: string; status: "draft" | "active" | "paused";
  starts_at: string; ends_at: string;                 // "YYYY-MM-DDTHH:mm" as a date and time field gives it, in the administrator's own time zone
  max_impressions: string; max_clicks: string;
}
export const emptyForm = (): AdForm => ({ headline: "", line: "", button_label: "", link: "", image_url: "", image_alt: "", audience: "both", topics: [], placements: [], format: "inline", priority: "50", status: "draft", starts_at: "", ends_at: "", max_impressions: "", max_clicks: "" });

const between = (s: string, a: number, b: number) => s.trim().length >= a && s.trim().length <= b;
const whole = (s: string) => /^\d+$/.test(s.trim());

/** field name -> what is wrong with it; empty when the form can be saved */
export function adProblems(f: AdForm): Record<string, string> {
  const p: Record<string, string> = {};
  if (!between(f.headline, 3, 70)) p.headline = "The headline needs 3 to 70 characters.";
  else if (!adWordingOk(f.headline)) p.headline = "That wording is not allowed (no markup, no retired product names, American spelling).";
  if (!between(f.line, 3, 140)) p.line = "The line needs 3 to 140 characters.";
  else if (!adWordingOk(f.line)) p.line = "That wording is not allowed (no markup, no retired product names, American spelling).";
  if (!between(f.button_label, 2, 28)) p.button_label = "The button needs 2 to 28 characters.";
  else if (!adWordingOk(f.button_label)) p.button_label = "That wording is not allowed.";
  if (!isSafeAdLink(f.link.trim())) p.link = "Use a path in this site such as /employers, or an address that starts with https://.";
  if (f.image_url.trim()) {
    if (!isSafeAdImage(f.image_url.trim())) p.image_url = "A picture address is a path in this site or an address that starts with https://.";
    if (!f.image_alt.trim()) p.image_alt = "Describe the picture in a few words.";
  }
  if (f.image_alt.length > 140 || (f.image_alt.trim() && !adWordingOk(f.image_alt))) p.image_alt = "Up to 140 characters, no markup.";
  if (!whole(f.priority) || Number(f.priority) > 100) p.priority = "A whole number from 0 to 100.";
  if (f.topics.some((t) => !(TOPICS as readonly string[]).includes(t))) p.topics = "Unknown topic.";
  if (f.placements.some((t) => !(PLACEMENTS as readonly string[]).includes(t))) p.placements = "Unknown place.";
  const a = f.starts_at ? Date.parse(f.starts_at) : null, b = f.ends_at ? Date.parse(f.ends_at) : null;
  if ((f.starts_at && Number.isNaN(a)) || (f.ends_at && Number.isNaN(b))) p.starts_at = "That date is not valid.";
  else if (a !== null && b !== null && b <= a) p.ends_at = "The end must be after the start.";
  for (const k of ["max_impressions", "max_clicks"] as const) if (f[k].trim() && (!whole(f[k]) || Number(f[k]) < 1)) p[k] = "A whole number above 0, or leave empty.";
  return p;
}

/** the form as the record the database function takes */
export function toPayload(f: AdForm): Record<string, unknown> {
  return {
    ...(f.ad_id ? { ad_id: f.ad_id } : {}),
    headline: f.headline.trim(), line: f.line.trim(), button_label: f.button_label.trim(), link: f.link.trim(),
    image_url: f.image_url.trim() || null, image_alt: f.image_url.trim() ? f.image_alt.trim() : null,
    audience: f.audience, topics: f.topics, placements: f.placements, format: f.format, priority: Number(f.priority), status: f.status,
    starts_at: f.starts_at ? new Date(f.starts_at).toISOString() : null, ends_at: f.ends_at ? new Date(f.ends_at).toISOString() : null,
    max_impressions: f.max_impressions.trim() || null, max_clicks: f.max_clicks.trim() || null,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
export const localInput = (iso: string | null | undefined): string => { if (!iso) return ""; const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export interface AdRow {
  ad_id: string; headline: string; line: string; button_label: string; link: string; image_url: string | null; image_alt: string | null; audience: Audience; topics: string[]; placements: string[];
  format: Format; priority: number; status: "draft" | "active" | "paused"; starts_at: string | null; ends_at: string | null; max_impressions: number | string | null; max_clicks: number | string | null;
}
export function fromRow(r: AdRow): AdForm {
  return { ad_id: r.ad_id, headline: r.headline, line: r.line, button_label: r.button_label, link: r.link, image_url: r.image_url ?? "", image_alt: r.image_alt ?? "", audience: r.audience, topics: r.topics ?? [], placements: r.placements ?? [], format: r.format,
    priority: String(r.priority), status: r.status, starts_at: localInput(r.starts_at), ends_at: localInput(r.ends_at), max_impressions: r.max_impressions === null ? "" : String(r.max_impressions), max_clicks: r.max_clicks === null ? "" : String(r.max_clicks) };
}

export interface CountRow { ad_id: string; day: string; placement: string; impressions: number | string; clicks: number | string }
export interface AdTotals { views: number; clicks: number; ctr: number | null; byPlacement: Record<string, { views: number; clicks: number }>; byDay: Record<string, { views: number; clicks: number }> }
/** click-through rate as a fraction, or null when there has been no view */
export const ctrOf = (views: number, clicks: number): number | null => (views > 0 ? clicks / views : null);
export const percent = (x: number | null) => (x === null ? "no views yet" : `${(x * 100).toFixed(x < 0.1 ? 2 : 1)}%`);

/** the counts of every ad, totalled; views and clicks per place and per day */
export function totalsByAd(rows: CountRow[]): Map<string, AdTotals> {
  const out = new Map<string, AdTotals>();
  for (const r of rows) {
    const t = out.get(r.ad_id) ?? { views: 0, clicks: 0, ctr: null, byPlacement: {}, byDay: {} };
    const v = Number(r.impressions) || 0, k = Number(r.clicks) || 0;
    t.views += v; t.clicks += k;
    (t.byPlacement[r.placement] ??= { views: 0, clicks: 0 }).views += v; t.byPlacement[r.placement].clicks += k;
    (t.byDay[r.day] ??= { views: 0, clicks: 0 }).views += v; t.byDay[r.day].clicks += k;
    out.set(r.ad_id, t);
  }
  for (const t of out.values()) t.ctr = ctrOf(t.views, t.clicks);
  return out;
}

export type Standing = "draft" | "paused" | "scheduled" | "ended" | "over its cap" | "live";
/** where an ad stands now, as an administrator reads it */
export function standing(r: Pick<AdRow, "status" | "starts_at" | "ends_at" | "max_impressions">, views: number, now: number): Standing {
  if (r.status === "draft") return "draft";
  if (r.status === "paused") return "paused";
  if (r.starts_at && now < Date.parse(r.starts_at)) return "scheduled";
  if (r.ends_at && now >= Date.parse(r.ends_at)) return "ended";
  if (r.max_impressions !== null && views >= Number(r.max_impressions)) return "over its cap";
  return "live";
}

/** a plain reason for an error from the database */
export function explain(message: string): string {
  if (message.includes("ADS_ADMIN_ONLY")) return "Only an administrator can do that.";
  if (message.includes("ADS_NOT_FOUND")) return "That ad no longer exists.";
  if (message.includes("ads_link_check")) return "The link is not allowed: use a path in this site or an https:// address.";
  if (message.includes("ads_image_url_check")) return "The picture address is not allowed.";
  if (message.includes("ads_image_needs_alt_check")) return "A picture needs a description.";
  if (message.includes("ads_dates_check")) return "The end must be after the start.";
  return message;
}

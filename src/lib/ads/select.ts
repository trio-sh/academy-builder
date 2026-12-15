/**
 * Choosing the ad to show: pure functions, no browser, no clock of their own, no random of their own. Everything that changes the answer is in the context passed in, so the same context
 * and the same seed always give the same ad, and the rules can be tested one at a time.
 *
 * Two steps. First the HARD rules: an ad that breaks any of them is never returned (not active, outside its dates, over its impression cap, wrong format or place, for the other side of a
 * signed-in person, already shown too often today, or already used elsewhere on the page). Then the choice among what is left: a fitness for each ad made of
 *   audience match + page-topic match + the priority an administrator set + click-through rate (smoothed, so a new ad is not buried by having no history)
 *   minus a penalty for how often this visitor has already seen it today and for having just seen it (so a slot rotates),
 * and a small share of choices (the exploration rate) that pick any relevant ad at random so every ad keeps getting a fair chance to show what it can do.
 */
import type { Audience, Format, Lean, Placement, Topic } from "./topics";

export interface AdRecord {
  ad_id: string;
  headline: string;
  line: string;
  button_label: string;
  link: string;
  image_url: string | null;
  image_alt: string | null;
  audience: Audience;
  topics: string[];
  placements: string[];            // empty: every place
  format: Format;
  priority: number;                // 0 to 100, set by an administrator
  status: "draft" | "active" | "paused";
  starts_at: string | null;
  ends_at: string | null;
  max_impressions: number | null;
  views: number;                   // totals so far, for click-through rate and the cap
  clicks: number;
}

/** a signed-in candidate, a signed-in employer, or anyone else (not signed in, or another role) */
export type Viewer = "candidate" | "employer" | "visitor";
/** how often this visitor has seen an ad today, and when last (kept on the visitor's own device) */
export interface FreqEntry { n: number; last: number }
export type FreqMap = Record<string, FreqEntry>;

export interface Context {
  now: number;                     // ms since 1970
  viewer: Viewer;
  lean: Lean;                      // which side the page leans to (only used for a visitor)
  topic: Topic | null;             // the page's topic
  format: "inline" | "popup";
  placement: Placement;
  freq: FreqMap;
  recent: string[];                // ads shown to this visitor lately, oldest first, newest last
  exclude?: string[];              // ads not to return (already used on this page)
  rng: () => number;               // 0 up to but not including 1
}

export interface Options {
  dailyCap: number;                // the most times one visitor sees one ad in a day
  exploreRate: number;             // share of choices made at random among the relevant ads
  priorCtr: number;                // the click-through rate assumed for an ad with no history
  priorViews: number;              // how many views that assumption is worth
  weights: { audience: number; topic: number; priority: number; ctr: number; frequency: number; recency: number; jitter: number };
}

export const DEFAULTS: Options = {
  dailyCap: 12, exploreRate: 0.1, priorCtr: 0.02, priorViews: 100,
  weights: { audience: 3, topic: 3, priority: 2, ctr: 2, frequency: 2, recency: 2.5, jitter: 0.2 },
};

/** a small seeded generator (mulberry32): the same seed always gives the same run of numbers */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** click-through rate with a prior: (clicks + prior x weight) / (views + weight). With no history it is the prior; with a lot of history it is the real rate. */
export function smoothedCtr(clicks: number, views: number, priorCtr = DEFAULTS.priorCtr, priorViews = DEFAULTS.priorViews): number {
  const c = Math.max(0, clicks || 0), v = Math.max(0, views || 0);
  return (Math.min(c, v) + priorCtr * priorViews) / (v + priorViews);
}

const time = (s: string | null) => (s === null ? null : Date.parse(s));

/** why an ad may not be shown in this context, or null when it may. The reasons are plain words, so a test can say which rule stopped it. */
export function ineligibleReason(ad: AdRecord, ctx: Context, o: Options = DEFAULTS): string | null {
  if (ad.status !== "active") return "status";
  const from = time(ad.starts_at), to = time(ad.ends_at);
  if (from !== null && !Number.isNaN(from) && ctx.now < from) return "not-started";
  if (to !== null && !Number.isNaN(to) && ctx.now >= to) return "ended";
  if (ad.max_impressions !== null && ad.views >= ad.max_impressions) return "impression-cap";
  if (ad.format !== "both" && ad.format !== ctx.format) return "format";
  if (ctx.format === "inline" && ad.placements.length > 0 && !ad.placements.includes(ctx.placement)) return "placement";
  if (ctx.format === "popup" && ad.placements.length > 0 && !ad.placements.includes("popup")) return "placement";
  if (ctx.viewer !== "visitor" && ad.audience !== "both" && ad.audience !== ctx.viewer) return "audience";
  if ((ctx.exclude ?? []).includes(ad.ad_id)) return "excluded";
  if ((ctx.freq[ad.ad_id]?.n ?? 0) >= o.dailyCap) return "frequency-cap";
  return null;
}

export const isEligible = (ad: AdRecord, ctx: Context, o: Options = DEFAULTS) => ineligibleReason(ad, ctx, o) === null;

/** 0 to 1: how well the ad's side matches who is looking. A signed-in person: their own side 1, an ad for both 0.6 (the other side is already out). A visitor: follows the page's lean. */
export function audienceMatch(ad: AdRecord, ctx: Pick<Context, "viewer" | "lean">): number {
  if (ctx.viewer !== "visitor") return ad.audience === ctx.viewer ? 1 : ad.audience === "both" ? 0.6 : 0;
  if (ctx.lean === "neutral") return ad.audience === "both" ? 1 : 0.7;
  return ad.audience === ctx.lean ? 1 : ad.audience === "both" ? 0.7 : 0.2;
}

/** 0 to 1: 1 when the ad names the page's topic, 0.4 when it names no topic (it suits any page), 0 when it names other topics only */
export function topicMatch(ad: AdRecord, topic: Topic | null): number {
  if (topic === null) return 0.5;
  if (ad.topics.length === 0) return 0.4;
  return ad.topics.includes(topic) ? 1 : 0;
}

/** the fitness of an ad that is already eligible: higher is better. The random part is a small jitter so equal ads take turns. */
export function fitness(ad: AdRecord, ctx: Context, o: Options = DEFAULTS): number {
  const w = o.weights;
  const ctr = smoothedCtr(ad.clicks, ad.views, o.priorCtr, o.priorViews);
  const ctrPart = ctr / (ctr + 0.05);                                   // 0 to 1, rises quickly then flattens
  const seen = Math.min(1, (ctx.freq[ad.ad_id]?.n ?? 0) / o.dailyCap);
  const at = ctx.recent.lastIndexOf(ad.ad_id);
  const recency = at < 0 ? 0 : Math.pow(0.5, ctx.recent.length - 1 - at);   // the one shown last 1, the one before 0.5, ...
  return w.audience * audienceMatch(ad, ctx) + w.topic * topicMatch(ad, ctx.topic) + w.priority * (Math.min(100, Math.max(0, ad.priority)) / 100) + w.ctr * ctrPart
    - w.frequency * seen - w.recency * recency + w.jitter * ctx.rng();
}

/** every ad that may be shown in this context */
export const eligibleAds = (ads: AdRecord[], ctx: Context, o: Options = DEFAULTS): AdRecord[] => ads.filter((a) => isEligible(a, ctx, o));

/**
 * The ad to show, or null when there is none. Never returns an ad that breaks a hard rule. The order of `ads` does not matter. Deterministic for a given context and seed.
 * Ads that fit the page's topic are preferred; only when none does is an ad for another topic used.
 */
export function selectAd(ads: AdRecord[], ctx: Context, o: Options = DEFAULTS): AdRecord | null {
  const ok = eligibleAds(ads, ctx, o).sort((a, b) => (a.ad_id < b.ad_id ? -1 : a.ad_id > b.ad_id ? 1 : 0));
  if (ok.length === 0) return null;
  const relevant = ok.filter((a) => topicMatch(a, ctx.topic) > 0);
  const pool = relevant.length > 0 ? relevant : ok;
  if (ctx.rng() < o.exploreRate) return pool[Math.min(pool.length - 1, Math.floor(ctx.rng() * pool.length))];
  let best = pool[0], bestFit = -Infinity;
  for (const a of pool) { const f = fitness(a, ctx, o); if (f > bestFit) { best = a; bestFit = f; } }
  return best;
}

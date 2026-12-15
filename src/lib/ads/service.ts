/**
 * The ads' link to the database: read the ads that are live, add one view or one click. Everything here fails silently: an ad that cannot be loaded is simply not shown, and a count that cannot
 * be sent is lost, and neither ever reaches the page. The list is fetched lazily (never before the page has rendered), kept in memory and in the visit's own storage for a minute, and
 * every row is checked again here before it can be shown (a link that is not safe is dropped, whatever the database said).
 */
import { supabase } from "@/integrations/supabase/client";
import { isSafeAdImage, isSafeAdLink } from "./link";
import { LIST_KEY, LIST_TTL_MS, readList, visitStore, writeList, type Store } from "./frequency";
import type { AdRecord } from "./select";
import { PLACEMENTS, TOPICS, type Placement } from "./topics";

const rpc = supabase as unknown as { rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }> };

const str = (v: unknown): v is string => typeof v === "string";
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);

/** a row from the database as an ad, or null if it is not one a page may show */
export function toAd(row: unknown): AdRecord | null {
  const r = row as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  if (!str(r.ad_id) || !str(r.headline) || !str(r.line) || !str(r.button_label) || !isSafeAdLink(r.link)) return null;
  if (r.image_url !== null && r.image_url !== undefined && (!isSafeAdImage(r.image_url) || !str(r.image_alt) || r.image_alt.trim() === "")) return null;
  if (r.audience !== "candidate" && r.audience !== "employer" && r.audience !== "both") return null;
  if (r.format !== "inline" && r.format !== "popup" && r.format !== "both") return null;
  if (r.status !== "active" && r.status !== "draft" && r.status !== "paused") return null;
  const priority = num(r.priority); if (!Number.isFinite(priority)) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(str) : []);
  const views = num(r.views), clicks = num(r.clicks), cap = r.max_impressions === null || r.max_impressions === undefined ? null : num(r.max_impressions);
  return {
    ad_id: r.ad_id, headline: r.headline, line: r.line, button_label: r.button_label, link: r.link,
    image_url: (r.image_url as string | null | undefined) ?? null, image_alt: str(r.image_alt) ? r.image_alt : null,
    audience: r.audience, topics: list(r.topics).filter((t) => (TOPICS as readonly string[]).includes(t)), placements: list(r.placements).filter((p) => (PLACEMENTS as readonly string[]).includes(p)),
    format: r.format, priority, status: r.status,
    starts_at: str(r.starts_at) ? r.starts_at : null, ends_at: str(r.ends_at) ? r.ends_at : null,
    max_impressions: cap !== null && Number.isFinite(cap) ? cap : null, views: Number.isFinite(views) ? views : 0, clicks: Number.isFinite(clicks) ? clicks : 0,
  };
}

let memory: { at: number; ads: AdRecord[] } | null = null;
let inflight: Promise<AdRecord[]> | null = null;

/** forget what was fetched (for tests, and after an administrator changes an ad) */
export function forgetAds(store: Store = visitStore) { memory = null; inflight = null; try { store.remove(LIST_KEY); } catch { /* nothing */ } }

/** the ads that are live now; an empty list when they cannot be loaded. Never throws. */
export async function loadAds(now: () => number = Date.now, store: Store = visitStore): Promise<AdRecord[]> {
  try {
    const t = now();
    if (memory && t - memory.at < LIST_TTL_MS && t >= memory.at) return memory.ads;
    const kept = readList(store, t);
    if (kept) { memory = { at: t, ads: kept }; return kept; }
    if (inflight) return await inflight;
    inflight = (async () => {
      try {
        const { data, error } = await rpc.rpc("ads_public", {});
        if (error || !Array.isArray(data)) { memory = { at: t - LIST_TTL_MS + 15_000, ads: [] }; return []; }   // a failure is remembered for 15 seconds, not a minute
        const ads = data.map(toAd).filter((a): a is AdRecord => a !== null);
        memory = { at: t, ads }; writeList(store, t, ads);
        return ads;
      } catch { memory = { at: t - LIST_TTL_MS + 15_000, ads: [] }; return []; }
      finally { inflight = null; }
    })();
    return await inflight;
  } catch { return []; }
}

/** one view or one click, fire and forget. The answer (counted, limited, refused) is of no interest to the page. */
export function countAd(adId: string, kind: "impression" | "click", placement: Placement): void {
  try { void Promise.resolve(rpc.rpc("ad_count", { p_ad: adId, p_kind: kind, p_placement: placement })).catch(() => {}); } catch { /* a count that cannot be sent is lost */ }
}

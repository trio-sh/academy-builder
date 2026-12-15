import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import "@/components/ads/ads.css";
import { AdCard } from "@/components/ads/AdCard";
import { recordClick, recordSighting, useRuntime } from "@/components/ads/runtime";
import { deviceStore, pushRecent, readFreq, readRecent, visitStore } from "@/lib/ads/frequency";
import { selectAd, type AdRecord } from "@/lib/ads/select";
import { pageLean, pageTopic, slotForPath, type Placement } from "@/lib/ads/topics";

export const ROTATE_MS = 45_000;
const SEEN_MS = 600;                    // an ad counts as seen once half of it has been on screen this long

/**
 * A space for one ad, reserved in the page layout at a fixed height so nothing moves when the ad arrives, rotates or is gone. The ad is chosen when the page changes, and again every
 * 45 seconds while the tab is showing, from the ads that suit this page and this visitor (src/lib/ads/select.ts). While the list is loading the space is held empty; if there is nothing to
 * show once it has loaded, the space closes up. Nothing here can break the page: a failure shows no ad.
 */
export function AdSlot({ placement, rotateMs = ROTATE_MS, className = "" }: { placement: Placement; rotateMs?: number; className?: string }) {
  const { pathname } = useLocation();
  const rt = useRuntime();
  const [choice, setChoice] = useState<{ ad: AdRecord | null } | null>(null);   // a new object each time a different ad is put on show, so each is counted once
  const ad = choice?.ad ?? null;
  const decided = choice !== null;
  const [tick, setTick] = useState(0);
  const latest = useRef(rt); latest.current = rt;
  const box = useRef<HTMLDivElement>(null);

  const choose = useCallback(() => {
    try {
      const r = latest.current;
      const now = Date.now();
      const pick = selectAd(r.ads, { now, viewer: r.viewer ?? "visitor", lean: pageLean(pathname), topic: pageTopic(pathname), format: "inline", placement, freq: readFreq(deviceStore, now), recent: readRecent(visitStore), rng: Math.random });
      setChoice((prev) => (prev && (prev.ad?.ad_id ?? null) === (pick?.ad_id ?? null) ? prev : { ad: pick }));
    } catch { setChoice({ ad: null }); }
  }, [pathname, placement]);

  const ready = rt.status === "ready";
  useEffect(() => { if (ready) choose(); }, [ready, choose, tick, rt.viewer]);
  // the list changed under an ad that is showing (it was paused, ended, or reached its cap): choose again at once
  useEffect(() => { if (ad && !rt.ads.some((a) => a.ad_id === ad.ad_id)) setTick((t) => t + 1); }, [rt.ads, ad]);
  useEffect(() => {
    if (!ready || rotateMs <= 0) return;
    const id = window.setInterval(() => { if (typeof document === "undefined" || document.visibilityState === "visible") setTick((t) => t + 1); }, rotateMs);
    return () => window.clearInterval(id);
  }, [ready, rotateMs]);

  // an ad that has been put on the page is remembered for the rotation, seen or not, so the next page takes a different one
  useEffect(() => { if (choice?.ad) { try { pushRecent(visitStore, choice.ad.ad_id); } catch { /* nothing to do */ } } }, [choice]);

  // count one view when the ad has really been on screen (or at once where the browser cannot tell)
  useEffect(() => {
    if (!choice?.ad) return;
    const shown = choice.ad;
    const done = () => { try { recordSighting(shown, placement); } catch { /* nothing to do */ } };
    const el = box.current;
    if (typeof IntersectionObserver === "undefined" || !el) { done(); return; }
    let timer: number | undefined;
    const io = new IntersectionObserver((entries) => {
      const on = entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.5);
      if (on && timer === undefined) timer = window.setTimeout(() => { io.disconnect(); done(); }, SEEN_MS);
      if (!on && timer !== undefined) { window.clearTimeout(timer); timer = undefined; }
    }, { threshold: [0, 0.5, 1] });
    io.observe(el);
    return () => { io.disconnect(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [choice, placement]);

  if (rt.status === "idle") return null;
  if (decided && !ad && ready) return null;       // nothing to show: the space closes up
  return (
    <div className={`px-4 py-6 sm:px-6 ${className}`} data-cms-ignore data-testid="ad-slot-wrap">
      <div ref={box} className="t3a-ad-slot mx-auto max-w-5xl" data-testid={`ad-slot-${placement}`} data-state={ad ? "ad" : "loading"} aria-hidden={ad ? undefined : true}>
        {ad && <AdCard ad={ad} variant="inline" onClick={() => recordClick(ad, placement)} testId={`ad-${ad.ad_id}`} />}
      </div>
    </div>
  );
}

/** the space for the page the visitor is on, if that page has one (the pages that carry none are listed in src/lib/ads/topics.ts) */
export function RouteAdSlot() {
  const { pathname } = useLocation();
  const slot = slotForPath(pathname);
  return slot ? <AdSlot key={slot} placement={slot} /> : null;
}

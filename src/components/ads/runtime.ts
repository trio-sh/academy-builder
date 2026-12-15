/**
 * What every ad on the page shares: the list of live ads, who is looking, and the one place sightings are recorded. A tiny store (no provider needed), so a slot anywhere on a page can read it
 * and a page that has no runtime mounted (a test, a print view) simply shows no ad.
 */
import { useSyncExternalStore } from "react";
import { bumpFreq, deviceStore, pushRecent, visitStore } from "@/lib/ads/frequency";
import { countAd } from "@/lib/ads/service";
import type { AdRecord, Viewer } from "@/lib/ads/select";
import type { Placement } from "@/lib/ads/topics";

export interface RuntimeState {
  /** idle: no runtime on this page; loading: waiting for the list or for who is looking; ready: both known */
  status: "idle" | "loading" | "ready";
  ads: AdRecord[];
  viewer: Viewer | null;
}

let state: RuntimeState = { status: "idle", ads: [], viewer: null };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const getRuntime = () => state;
export function setRuntime(patch: Partial<RuntimeState>) {
  const next = { ...state, ...patch };
  if (patch.status === undefined && next.status !== "idle") next.status = next.viewer !== null && ready.list ? "ready" : "loading";
  state = next; emit();
}
const ready = { list: false };
/** the list has been fetched (even if it came back empty) */
export function setAds(ads: AdRecord[]) { ready.list = true; setRuntime({ ads }); }
export function startRuntime() { ready.list = false; state = { ...state, status: "loading" }; emit(); }
export function resetRuntime() { ready.list = false; state = { status: "idle", ads: [], viewer: null }; emit(); }

export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useRuntime = () => useSyncExternalStore(subscribe, getRuntime, getRuntime);

/** an ad has been seen: it counts towards this visitor's frequency cap and rotation, and one view is added to the database count */
export function recordSighting(ad: AdRecord, placement: Placement, now: number = Date.now()) {
  try { bumpFreq(deviceStore, ad.ad_id, now); pushRecent(visitStore, ad.ad_id); } catch { /* the device's memory is a convenience */ }
  countAd(ad.ad_id, "impression", placement);
}
export const recordClick = (ad: AdRecord, placement: Placement) => countAd(ad.ad_id, "click", placement);

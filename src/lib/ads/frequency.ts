/**
 * What the visitor's own device remembers about ads: how often each ad has been seen today (for the frequency cap), which ads were shown lately (so a slot rotates), whether the pop-up has
 * already opened this visit, and a short-lived copy of the ad list. None of it is sent anywhere. Storage can be missing or refuse to work (private windows, blocked site data, a full disk):
 * every read and write is wrapped, and when the browser's storage fails the same keys are kept in memory for the life of the page, so the page and its ads still behave.
 */
import type { AdRecord, FreqMap } from "./select";

export interface Store { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }

/** a store over a browser storage object (or nothing). Where the storage will not take or give a value, that key is kept in memory for the life of the page instead. */
export function makeStore(backing: () => Storage | null | undefined): Store {
  const memory = new Map<string, string>();
  const inMemory = new Set<string>();     // keys whose latest value could not be written to the storage
  return {
    get(key) {
      if (inMemory.has(key)) return memory.get(key) ?? null;
      try { const b = backing(); if (b) return b.getItem(key); } catch { /* fall through to memory */ }
      return memory.get(key) ?? null;
    },
    set(key, value) {
      try { const b = backing(); if (b) { b.setItem(key, value); inMemory.delete(key); return; } } catch { /* kept in memory */ }
      memory.set(key, value); inMemory.add(key);
    },
    remove(key) {
      memory.delete(key); inMemory.delete(key);
      try { backing()?.removeItem(key); } catch { /* nothing to do */ }
    },
  };
}

const win = (kind: "localStorage" | "sessionStorage") => () => { try { return typeof window === "undefined" ? null : window[kind]; } catch { return null; } };
export const deviceStore: Store = makeStore(win("localStorage"));
export const visitStore: Store = makeStore(win("sessionStorage"));

export const FREQ_KEY = "t3a.ads.freq.v1";
export const RECENT_KEY = "t3a.ads.recent.v1";
export const POPUP_KEY = "t3a.ads.popup.v1";
export const LIST_KEY = "t3a.ads.list.v1";

/** the day, as the database counts it (UTC), so "today" is the same everywhere */
export const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

const parse = (s: string | null): unknown => { if (s === null) return null; try { return JSON.parse(s); } catch { return null; } };

/** how often each ad has been seen today; anything unreadable or from an earlier day is nothing */
export function readFreq(store: Store, now: number): FreqMap {
  const v = parse(store.get(FREQ_KEY)) as { day?: unknown; ads?: unknown } | null;
  if (!v || v.day !== dayOf(now) || !v.ads || typeof v.ads !== "object") return {};
  const out: FreqMap = {};
  for (const [id, e] of Object.entries(v.ads as Record<string, unknown>)) {
    const n = (e as { n?: unknown })?.n, last = (e as { last?: unknown })?.last;
    if (typeof n === "number" && Number.isFinite(n) && n >= 0 && typeof last === "number" && Number.isFinite(last)) out[id] = { n: Math.floor(n), last };
  }
  return out;
}

/** one more sighting of an ad today */
export function bumpFreq(store: Store, id: string, now: number): FreqMap {
  const f = readFreq(store, now);
  f[id] = { n: (f[id]?.n ?? 0) + 1, last: now };
  store.set(FREQ_KEY, JSON.stringify({ day: dayOf(now), ads: f }));
  return f;
}

/** ads shown lately in this visit, oldest first (at most 6 remembered) */
export function readRecent(store: Store): string[] {
  const v = parse(store.get(RECENT_KEY));
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-6) : [];
}
export function pushRecent(store: Store, id: string): string[] {
  const r = readRecent(store).filter((x) => x !== id); r.push(id);
  const keep = r.slice(-6); store.set(RECENT_KEY, JSON.stringify(keep)); return keep;
}

export const popupShown = (store: Store) => store.get(POPUP_KEY) === "1";
export const markPopupShown = (store: Store) => store.set(POPUP_KEY, "1");

/** the ad list as last fetched, kept for a short time so moving between pages does not fetch it again */
export const LIST_TTL_MS = 60_000;
export function readList(store: Store, now: number): AdRecord[] | null {
  const v = parse(store.get(LIST_KEY)) as { at?: unknown; ads?: unknown } | null;
  if (!v || typeof v.at !== "number" || now - v.at > LIST_TTL_MS || now < v.at || !Array.isArray(v.ads)) return null;
  return v.ads as AdRecord[];
}
export const writeList = (store: Store, now: number, ads: AdRecord[]) => store.set(LIST_KEY, JSON.stringify({ at: now, ads }));

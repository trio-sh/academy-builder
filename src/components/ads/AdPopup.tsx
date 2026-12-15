import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import "@/components/ads/ads.css";
import { AdCard, AD_LABEL } from "@/components/ads/AdCard";
import { getRuntime, recordClick, recordSighting, useRuntime } from "@/components/ads/runtime";
import { deviceStore, markPopupShown, popupShown, readFreq, readRecent, visitStore } from "@/lib/ads/frequency";
import { selectAd, type AdRecord } from "@/lib/ads/select";
import { pageLean, pageTopic, popupAllowedOnPath } from "@/lib/ads/topics";

/** how long after the page opens the pop-up may appear, how long it stays, and how long a person must have stopped typing */
export const POPUP_DELAY_MS = 6_000;
export const POPUP_STAY_MS = 9_000;
export const TYPING_QUIET_MS = 4_000;
const RETRY_MS = 2_000, MAX_TRIES = 8, LEAVE_MS = 280;

let lastTyping = 0;
/** whether the person is in a field now, or has typed a moment ago */
export function isTyping(now: number = Date.now(), doc: Document = document): boolean {
  const el = doc.activeElement as HTMLElement | null;
  if (el) {
    const tag = el.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable) return true;
    if (tag === "INPUT" && !["button", "submit", "reset", "checkbox", "radio", "range", "color", "file", "image"].includes((el as HTMLInputElement).type)) return true;
  }
  return now - lastTyping < TYPING_QUIET_MS;
}
/** a form with a visible field to fill in is on the page: a sign-in, a sign-up, a payment, a contact form. No pop-up over it. */
export function formOnPage(doc: Document = document): boolean {
  return [...doc.querySelectorAll("form input, form textarea, form select")].some((f) => {
    const t = (f as HTMLInputElement).type;
    if (t === "hidden" || t === "button" || t === "submit") return false;
    if (f.closest("[hidden], [aria-hidden='true']")) return false;
    const st = getComputedStyle(f as HTMLElement);
    return st.display !== "none" && st.visibility !== "hidden";
  });
}

/**
 * The small card that slides in at the lower left, stays a few seconds and goes by itself. Never more than once a visit, never over a page that is not on the list (sign-in and sign-up, the contact
 * form, payment, the meeting rooms, anything signed-in), never while someone is typing or a form is on the page; it takes no focus and traps none; Escape or the close button closes it at once.
 */
export function AdPopup() {
  const { pathname } = useLocation();
  const rt = useRuntime();
  const [ad, setAd] = useState<AdRecord | null>(null);
  const [state, setState] = useState<"closed" | "open">("closed");
  const path = useRef(pathname); path.current = pathname;
  const shown = useRef(false);
  const stay = useRef<number | undefined>(undefined);
  const leave = useRef<number | undefined>(undefined);

  const close = useCallback(() => {
    window.clearTimeout(stay.current); stay.current = undefined;
    setState("closed");
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.clearTimeout(leave.current);
    leave.current = window.setTimeout(() => setAd(null), reduced ? 0 : LEAVE_MS);
  }, []);

  // typing is remembered for a few seconds, so a pop-up never opens in the middle of a sentence
  useEffect(() => {
    const on = () => { lastTyping = Date.now(); };
    document.addEventListener("keydown", on, true); document.addEventListener("input", on, true);
    return () => { document.removeEventListener("keydown", on, true); document.removeEventListener("input", on, true); lastTyping = 0; };
  }, []);

  // when to try: a while after the page opens, once the list is known, on a page that allows it, if it has not opened this visit
  const ready = rt.status === "ready";
  const allowed = popupAllowedOnPath(pathname);
  useEffect(() => {
    if (!ready || !allowed || shown.current || popupShown(visitStore)) return;
    let tries = 0; let timer: number | undefined;
    const attempt = () => {
      if (shown.current || popupShown(visitStore) || !popupAllowedOnPath(path.current)) return;
      if (isTyping() || formOnPage()) { if (++tries < MAX_TRIES) timer = window.setTimeout(attempt, RETRY_MS); return; }
      try {
        const now = Date.now(), r = getRuntime();
        const pick = selectAd(r.ads, { now, viewer: r.viewer ?? "visitor", lean: pageLean(path.current), topic: pageTopic(path.current), format: "popup", placement: "popup", freq: readFreq(deviceStore, now), recent: readRecent(visitStore), rng: Math.random });
        if (!pick) return;
        shown.current = true; markPopupShown(visitStore);
        setAd(pick); recordSighting(pick, "popup", now);
        window.setTimeout(() => setState("open"), 30);
        stay.current = window.setTimeout(close, POPUP_STAY_MS);
      } catch { /* a failure shows no pop-up */ }
    };
    timer = window.setTimeout(attempt, POPUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [ready, allowed, close]);

  // moving to a page that does not allow it takes it away at once
  useEffect(() => { if (ad && !allowed) close(); }, [allowed, ad, close]);
  // Escape closes it
  useEffect(() => {
    if (!ad) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [ad, close]);
  useEffect(() => () => { window.clearTimeout(stay.current); window.clearTimeout(leave.current); }, []);

  if (!ad) return null;
  return (
    <aside className="t3a-ad-popup" data-state={state} role="complementary" aria-label={AD_LABEL} data-cms-ignore data-testid="ad-popup">
      <AdCard ad={ad} variant="popup" testId={`ad-popup-${ad.ad_id}`} onClick={() => { recordClick(ad, "popup"); close(); }} onClose={close} />
    </aside>
  );
}

import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { AdPopup } from "@/components/ads/AdPopup";
import { resetRuntime, setAds, setRuntime, startRuntime } from "@/components/ads/runtime";
import { useAuth } from "@/contexts/AuthContext";
import { loadAds } from "@/lib/ads/service";

/** run the callback when the browser is idle (or soon, where it cannot tell), so the ads never compete with the page for its first paint */
const whenIdle = (fn: () => void): (() => void) => {
  const w = window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (n: number) => void };
  if (w.requestIdleCallback) { const id = w.requestIdleCallback(fn, { timeout: 1500 }); return () => w.cancelIdleCallback?.(id); }
  const id = window.setTimeout(fn, 150); return () => window.clearTimeout(id);
};

/**
 * Mounted once, next to the routes. Works out who is looking (a signed-in candidate, a signed-in employer, or anyone else), loads the list of live ads after the page has painted and
 * again, from the one-minute copy, whenever the visitor moves to another page, and owns the pop-up. It renders nothing itself, and anything that goes wrong here is swallowed.
 */
export function AdsRuntime() {
  const { pathname } = useLocation();
  const { profile, isLoading } = useAuth();
  const role = profile?.role ?? null;

  useEffect(() => { startRuntime(); return resetRuntime; }, []);
  useEffect(() => { setRuntime({ viewer: isLoading ? null : role === "candidate" ? "candidate" : role === "employer" ? "employer" : "visitor" }); }, [isLoading, role]);
  useEffect(() => {
    let alive = true;
    const stop = whenIdle(() => { void loadAds().then((ads) => { if (alive) setAds(ads); }).catch(() => { if (alive) setAds([]); }); });
    return () => { alive = false; stop(); };
  }, [pathname]);

  return <AdPopup />;
}

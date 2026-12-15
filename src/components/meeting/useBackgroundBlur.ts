import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { BackgroundBlur, loadPrefs, savePrefs, type BlurLevel, type EffectState } from "@/lib/meeting/blur";
import type { MeetingSession } from "@/lib/meeting/session";

/**
 * The blurred background during a call. The plain camera track (`raw`) is kept running underneath; the effect reads it and makes a second track which is what other people receive. Turning the blur off puts
 * the plain track back; leaving stops both. The blur never starts sending until its first blurred picture is ready, so nobody is sent a half-made picture.
 */
export function useBackgroundBlur(getSession: () => MeetingSession | null) {
  const [state, setState] = useState<EffectState | "off">("off"); const [level, setLevel] = useState<BlurLevel>(() => loadPrefs().level);
  const active = useRef<{ effect: BackgroundBlur; raw: MediaStreamTrack } | null>(null); const busy = useRef(false);

  /** the call began with a blur already running (from the screen before the call) */
  const adopt = useCallback((b: { effect: BackgroundBlur; raw: MediaStreamTrack; level: BlurLevel } | null | undefined) => {
    if (!b) return; active.current = { effect: b.effect, raw: b.raw }; setLevel(b.level); setState(b.effect.state === "unavailable" ? "unavailable" : "on");
  }, []);

  const enable = useCallback(async () => {
    const s = getSession(); if (!s || !s.hasCamera || active.current || busy.current) return; busy.current = true;
    const raw = s.localStream?.getVideoTracks()[0]; if (!raw) { busy.current = false; return; }
    setState("loading"); const effect = new BackgroundBlur({ source: raw, level });
    const ok = await effect.ready;
    if (!ok || !getSession()) { effect.stop(); setState("unavailable"); busy.current = false; toast.error("The blurred background could not start on this computer."); return; }
    await s.setLocalVideoTrack(effect.track); active.current = { effect, raw }; setState("on"); savePrefs({ on: true, level }); busy.current = false;
  }, [getSession, level]);

  const disable = useCallback(async () => {
    const a = active.current; const s = getSession(); if (!a) { setState("off"); return; }
    active.current = null;
    if (s) await s.setLocalVideoTrack(a.raw);
    a.effect.stop(); setState("off"); savePrefs({ on: false, level });
  }, [getSession, level]);

  const toggle = useCallback(() => { void (active.current ? disable() : enable()); }, [enable, disable]);
  const changeLevel = useCallback((l: BlurLevel) => { setLevel(l); active.current?.effect.setLevel(l); savePrefs({ on: !!active.current, level: l }); }, []);
  /** end of the call: stop the effect and the real camera under it */
  const dispose = useCallback(() => { const a = active.current; active.current = null; if (a) { a.effect.stop(); a.raw.stop(); } setState("off"); }, []);
  useEffect(() => () => { const a = active.current; if (a) { a.effect.stop(); a.raw.stop(); } }, []);
  return { state, level, adopt, enable, disable, toggle, changeLevel, dispose, isOn: () => !!active.current, slow: state === "on" && !!active.current?.effect.isSlow };
}

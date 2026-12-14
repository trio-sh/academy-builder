import { useEffect, useRef, useState } from "react";
import { levelOf, newSpeaker, nextSpeaker } from "@/lib/meeting/speaker";

/** who is speaking: every stream's loudness, read a few times a second, turned into one highlighted person (held briefly so it does not flicker) */
export function useActiveSpeaker(streams: Record<string, MediaStream | null>): string | null {
  const [active, setActive] = useState<string | null>(null);
  const streamsRef = useRef(streams); streamsRef.current = streams;
  useEffect(() => {
    const AC = window.AudioContext ?? (window as any).webkitAudioContext; if (!AC) return;
    const ctx: AudioContext = new AC();
    const taps = new Map<string, { trackId: string; an: AnalyserNode; src: MediaStreamAudioSourceNode; buf: Uint8Array }>();
    let state = newSpeaker();
    const timer = setInterval(() => {
      const levels: Record<string, number> = {};
      for (const [id, st] of Object.entries(streamsRef.current)) {
        const track = st?.getAudioTracks()[0];
        const tap = taps.get(id);
        if (!track) { if (tap) { tap.src.disconnect(); taps.delete(id); } continue; }
        let cur = tap;
        if (!cur || cur.trackId !== track.id) {
          cur?.src.disconnect();
          const an = ctx.createAnalyser(); an.fftSize = 512;
          const src = ctx.createMediaStreamSource(new MediaStream([track])); src.connect(an);
          cur = { trackId: track.id, an, src, buf: new Uint8Array(an.fftSize) }; taps.set(id, cur);
        }
        cur.an.getByteTimeDomainData(cur.buf as Uint8Array<ArrayBuffer>);
        levels[id] = track.enabled ? levelOf(cur.buf) : 0;
      }
      for (const id of [...taps.keys()]) if (!(id in streamsRef.current)) { taps.get(id)!.src.disconnect(); taps.delete(id); }
      const next = nextSpeaker(state, levels, Date.now());
      if (next.current !== state.current) setActive(next.current);
      state = next;
    }, 200);
    return () => { clearInterval(timer); for (const t of taps.values()) t.src.disconnect(); void ctx.close().catch(() => {}); };
  }, []);
  return active;
}

/** Who is speaking: the loudest person above a threshold, held for a moment so the highlight does not jump around between words. */
export const SPEAK_THRESHOLD = 0.04;
export const HOLD_MS = 1200;

/** loudness 0..1 from a time-domain audio reading (bytes centred on 128) */
export function levelOf(samples: ArrayLike<number>): number {
  if (!samples.length) return 0;
  let sum = 0; for (let i = 0; i < samples.length; i++) { const v = (samples[i] - 128) / 128; sum += v * v; }
  return Math.min(1, Math.sqrt(sum / samples.length) * 2.2);
}

export interface SpeakerState { current: string | null; since: number; lastHeard: number }
export const newSpeaker = (): SpeakerState => ({ current: null, since: 0, lastHeard: 0 });

/** the next state given everyone's current loudness; the current speaker keeps the highlight while they are still heard, or for a short hold after they stop */
export function nextSpeaker(s: SpeakerState, levels: Record<string, number>, now: number): SpeakerState {
  const loud = Object.entries(levels).filter(([, v]) => v >= SPEAK_THRESHOLD).sort((a, b) => b[1] - a[1]);
  if (s.current && (levels[s.current] ?? 0) >= SPEAK_THRESHOLD) {
    const top = loud[0];
    // someone else must be clearly louder (1.5 times) to take the highlight from the current speaker
    if (top && top[0] !== s.current && top[1] > (levels[s.current] ?? 0) * 1.5) return { current: top[0], since: now, lastHeard: now };
    return { ...s, lastHeard: now };
  }
  if (loud.length) return { current: loud[0][0], since: now, lastHeard: now };
  if (s.current && now - s.lastHeard < HOLD_MS && s.current in levels) return s;
  return { current: null, since: now, lastHeard: s.lastHeard };
}

/**
 * How good the connection to each person is, and what to do about it. A call to up to eleven people sends one copy of your video to each, so on a weak network the cheapest fix is to send
 * smaller, slower video before the picture freezes. Changes are made carefully: it takes two bad readings in a row to lower quality and four good ones to raise it, so it does not flap.
 */
export type Quality = "good" | "fair" | "poor" | "bad";
export interface Sample { rttMs: number | null; lossPct: number | null; outKbps: number | null }
export const ORDER: Quality[] = ["good", "fair", "poor", "bad"];

/** reads the numbers we care about out of a connection's statistics report */
export function readStats(report: { forEach: (cb: (s: any) => void) => void }): Sample {
  let rtt: number | null = null, lost = 0, received = 0, out: number | null = null;
  report.forEach((s: any) => {
    if (s.type === "candidate-pair" && (s.nominated || s.state === "succeeded") && typeof s.currentRoundTripTime === "number") rtt = s.currentRoundTripTime * 1000;
    if (s.type === "candidate-pair" && s.nominated && typeof s.availableOutgoingBitrate === "number") out = s.availableOutgoingBitrate / 1000;
    if (s.type === "inbound-rtp" && (s.kind === "video" || s.kind === "audio")) { lost += s.packetsLost ?? 0; received += s.packetsReceived ?? 0; }
  });
  const total = lost + received;
  return { rttMs: rtt, lossPct: total > 50 ? (lost / total) * 100 : null, outKbps: out };
}

/** one reading to a quality level */
export function classify(s: Sample): Quality {
  const loss = s.lossPct ?? 0, rtt = s.rttMs ?? 0, out = s.outKbps ?? Infinity;
  if (loss >= 15 || rtt >= 800 || out < 120) return "bad";
  if (loss >= 6 || rtt >= 400 || out < 300) return "poor";
  if (loss >= 2 || rtt >= 200 || out < 700) return "fair";
  return "good";
}
const severity = (q: Quality) => ORDER.indexOf(q);

/** with memory: lowers after two worse readings in a row, raises one step after four better ones */
export interface Tracker { level: Quality; worse: number; better: number }
export const newTracker = (): Tracker => ({ level: "good", worse: 0, better: 0 });
export function step(t: Tracker, reading: Quality): Tracker {
  const r = severity(reading), c = severity(t.level);
  if (r > c) { const worse = t.worse + 1; return worse >= 2 ? { level: reading, worse: 0, better: 0 } : { ...t, worse, better: 0 }; }
  if (r < c) { const better = t.better + 1; return better >= 4 ? { level: ORDER[c - 1], worse: 0, better: 0 } : { ...t, better, worse: 0 }; }
  return { ...t, worse: 0, better: 0 };
}

/** what to send at each level: a ceiling for the video's bit rate, how much to shrink it and its frame rate; at the worst level the video stops so the sound can get through */
export interface Plan { maxBitrate: number; scaleDown: number; maxFps: number; videoOn: boolean }
export const PLANS: Record<Quality, Plan> = {
  good: { maxBitrate: 900_000, scaleDown: 1, maxFps: 24, videoOn: true },
  fair: { maxBitrate: 450_000, scaleDown: 1.5, maxFps: 20, videoOn: true },
  poor: { maxBitrate: 180_000, scaleDown: 2, maxFps: 12, videoOn: true },
  bad: { maxBitrate: 0, scaleDown: 4, maxFps: 8, videoOn: false },
};
/** A call sends one copy of your video to each person, so with more people each copy must be lighter: the upload budget is shared, and big calls also shrink the picture and slow the frame rate. */
export const UPLOAD_BUDGET_BPS = 2_400_000;
export const sizeBucket = (peers: number) => (peers <= 3 ? 0 : peers <= 6 ? 1 : 2);
export function planFor(q: Quality, peers = 1): Plan {
  const base = PLANS[q];
  if (!base.videoOn) return base;
  const b = sizeBucket(peers);
  return { videoOn: true, maxBitrate: Math.min(base.maxBitrate, Math.max(60_000, Math.floor(UPLOAD_BUDGET_BPS / Math.max(1, peers)))), scaleDown: base.scaleDown * (b === 0 ? 1 : b === 1 ? 1.5 : 2), maxFps: b === 2 ? Math.min(base.maxFps, 15) : base.maxFps };
}
/** the worst connection among everyone we send to decides what we send */
export const worst = (levels: Quality[]): Quality => levels.reduce<Quality>((a, b) => (severity(b) > severity(a) ? b : a), "good");
export const QUALITY_LABEL: Record<Quality, string> = { good: "Good connection", fair: "Fair connection", poor: "Weak connection: video is reduced", bad: "Very weak connection: video is paused to keep the sound" };

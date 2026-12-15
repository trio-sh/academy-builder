/**
 * Background blur for the camera. A small model (Google's selfie segmentation, run by the browser on the person's own computer, never sent anywhere) says which parts of each picture are the person; the rest is
 * blurred and the two are put back together, and the result is a new camera track that is sent in place of the real one. The rules (strength, how often to run the model on a slow computer, how a mask becomes
 * a soft edge, what is remembered between meetings) are here and tested as plain code; the drawing and the model are at the bottom and are tested in a real browser with a real photograph.
 */
export type BlurLevel = "light" | "strong";
export const LEVELS: BlurLevel[] = ["light", "strong"];
/** how many pixels of blur for a 640 pixel wide picture */
export const radiusFor = (level: BlurLevel, width = 640) => Math.round((level === "strong" ? 16 : 8) * Math.max(0.5, width / 640));

export interface BlurPrefs { on: boolean; level: BlurLevel }
const KEY = "t3a-blur";
export const DEFAULT_PREFS: BlurPrefs = { on: false, level: "strong" };
export function loadPrefs(store: Pick<Storage, "getItem"> | null = safeStore()): BlurPrefs {
  try { const v = JSON.parse(store?.getItem(KEY) ?? "null"); return { on: v?.on === true, level: LEVELS.includes(v?.level) ? v.level : DEFAULT_PREFS.level }; } catch { return DEFAULT_PREFS; }
}
export function savePrefs(p: BlurPrefs, store: Pick<Storage, "setItem"> | null = safeStore()) { try { store?.setItem(KEY, JSON.stringify({ on: p.on === true, level: LEVELS.includes(p.level) ? p.level : DEFAULT_PREFS.level })); } catch { /* a private window forgets it */ } }
function safeStore(): Storage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }

/** a person's confidence (0 to 1) becomes how much of the real picture shows (0 to 255): sure of the background shows none, sure of the person shows all, and the edge is soft */
export function alphaFor(confidence: number): number {
  const c = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0;
  const lo = 0.35, hi = 0.65; if (c <= lo) return 0; if (c >= hi) return 255;
  const t = (c - lo) / (hi - lo); return Math.round(255 * t * t * (3 - 2 * t));
}
/** writes a model mask into RGBA pixels (white, with the alpha above) */
export function maskToPixels(mask: ArrayLike<number>, out: Uint8ClampedArray): void {
  const n = Math.min(mask.length, out.length >> 2);
  for (let i = 0; i < n; i++) { const o = i * 4; out[o] = 255; out[o + 1] = 255; out[o + 2] = 255; out[o + 3] = alphaFor(mask[i]); }
}

/**
 * How often to run the model. A computer that cannot keep up would make the picture jerky; instead the model is run on fewer pictures (the last mask is reused for the others) and, if it still cannot keep up,
 * the effect says it is too slow so the person can turn it off.
 */
export class Pacer {
  private times: number[] = []; every = 1; slow = false;
  constructor(private budgetMs = 1000 / 20, private window = 20) {}
  /** how long the last picture took to make */
  record(ms: number) {
    this.times.push(ms); if (this.times.length < this.window) return; const avg = this.times.reduce((a, b) => a + b, 0) / this.times.length; this.times = [];
    if (avg > this.budgetMs * 1.2) { if (this.every < 4) this.every += 1; else this.slow = true; }
    else if (avg < this.budgetMs * 0.6 && this.every > 1) { this.every -= 1; this.slow = false; }
  }
  shouldSegment(frame: number) { return frame % this.every === 0; }
}

export interface SegmentResult { mask: ArrayLike<number>; width: number; height: number }
export interface Segmenter { segment(video: HTMLVideoElement, timestampMs: number): SegmentResult | null; close(): void }
export type EffectState = "loading" | "on" | "unavailable";

// ---------- the browser parts
const BASE = "/vendor/mediapipe";
/** loads the model from our own site: the real graphics chip if there is one, else the processor */
export async function loadSegmenter(): Promise<Segmenter> {
  const mod = await import(/* @vite-ignore */ `${BASE}/vision_bundle.mjs`);
  const fileset = await mod.FilesetResolver.forVisionTasks(`${BASE}/wasm`);
  let seg: any = null; let lastError: unknown = null;
  for (const delegate of ["GPU", "CPU"]) {
    try { seg = await mod.ImageSegmenter.createFromOptions(fileset, { baseOptions: { modelAssetPath: `${BASE}/selfie_segmenter.tflite`, delegate }, runningMode: "VIDEO", outputCategoryMask: false, outputConfidenceMasks: true }); break; }
    catch (e) { lastError = e; }
  }
  if (!seg) throw lastError ?? new Error("segmenter_unavailable");
  return {
    segment(video, ts) {
      let out: SegmentResult | null = null;
      seg.segmentForVideo(video, ts, (r: any) => {
        const m = r?.confidenceMasks?.[0]; if (!m) return;
        // one mask: the confidence that a pixel is the person (a model with two masks puts the background first)
        const person = r.confidenceMasks.length > 1 ? r.confidenceMasks[1] : m;
        out = { mask: new Float32Array(person.getAsFloat32Array()), width: person.width, height: person.height };
      });
      return out;
    },
    close() { try { seg.close(); } catch { /* already closed */ } },
  };
}

export interface BlurOptions { source: MediaStreamTrack; level: BlurLevel; load?: () => Promise<Segmenter>; fps?: number; onState?: (s: EffectState) => void }
/** turns a camera track into a track with the background blurred. The real camera track is never stopped here (the call owns it); `stop()` ends only the effect. */
export class BackgroundBlur {
  readonly track: MediaStreamTrack; readonly ready: Promise<boolean>; state: EffectState = "loading"; private level: BlurLevel;
  private video: HTMLVideoElement; private canvas: HTMLCanvasElement; private g: CanvasRenderingContext2D; private person: HTMLCanvasElement; private pg: CanvasRenderingContext2D; private maskCanvas: HTMLCanvasElement; private mg: CanvasRenderingContext2D;
  private seg: Segmenter | null = null; private timer: ReturnType<typeof setTimeout> | null = null; private stopped = false; private frame = 0; private pacer = new Pacer(); private maskImage: ImageData | null = null; private haveMask = false; private startedAt = 0;
  private fps: number; private onState?: (s: EffectState) => void; private hasFilter: boolean;
  constructor(private o: BlurOptions) {
    this.level = o.level; this.fps = o.fps ?? 24; this.onState = o.onState;
    const s = o.source.getSettings(); const w = s.width || 640, h = s.height || 360;
    this.video = document.createElement("video"); this.video.muted = true; this.video.playsInline = true; this.video.srcObject = new MediaStream([o.source]);
    const mk = () => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
    this.canvas = mk(); this.person = mk(); this.maskCanvas = document.createElement("canvas");
    this.g = this.canvas.getContext("2d")!; this.pg = this.person.getContext("2d")!; this.mg = this.maskCanvas.getContext("2d")!;
    this.hasFilter = "filter" in this.g;
    this.track = this.canvas.captureStream(this.fps).getVideoTracks()[0];
    this.track.enabled = o.source.enabled; this.startedAt = performance.now();
    this.ready = this.init();
  }
  private async init(): Promise<boolean> {
    try { await this.video.play(); } catch { /* the picture may start a moment later */ }
    this.loop();                                                       // until the model is ready, the real picture is passed on unblurred, never a black one
    try { this.seg = await (this.o.load ?? loadSegmenter)(); } catch { this.setState("unavailable"); return false; }
    if (this.stopped) { this.seg.close(); return false; }
    this.setState("on"); return true;
  }
  private setState(s: EffectState) { this.state = s; this.onState?.(s); }
  get isSlow() { return this.pacer.slow; }
  setLevel(l: BlurLevel) { this.level = l; }
  private loop = () => {
    if (this.stopped) return; const t0 = performance.now();
    try { this.drawFrame(); } catch { /* a bad frame is skipped */ }
    this.pacer.record(performance.now() - t0);
    this.timer = setTimeout(this.loop, Math.max(0, 1000 / this.fps - (performance.now() - t0)));
  };
  private drawFrame() {
    const v = this.video; if (v.readyState < 2 || !v.videoWidth) return;
    const W = this.canvas.width, H = this.canvas.height; const g = this.g;
    if (this.state !== "on" || !this.seg) { g.drawImage(v, 0, 0, W, H); return; }
    if (this.pacer.shouldSegment(this.frame++) || !this.haveMask) {
      const r = this.seg.segment(v, performance.now() - this.startedAt + 1);
      if (r) { if (this.maskCanvas.width !== r.width || this.maskCanvas.height !== r.height) { this.maskCanvas.width = r.width; this.maskCanvas.height = r.height; this.maskImage = this.mg.createImageData(r.width, r.height); } maskToPixels(r.mask, this.maskImage!.data); this.mg.putImageData(this.maskImage!, 0, 0); this.haveMask = true; }
    }
    if (!this.haveMask) { g.drawImage(v, 0, 0, W, H); return; }
    const radius = radiusFor(this.level, W);
    // the background: the whole picture, blurred
    if (this.hasFilter) { g.save(); g.filter = `blur(${radius}px)`; g.drawImage(v, -radius, -radius, W + radius * 2, H + radius * 2); g.restore(); }
    else { const sw = Math.max(8, Math.round(W / (radius || 1))), sh = Math.max(8, Math.round(H / (radius || 1))); this.pg.imageSmoothingEnabled = true; this.pg.drawImage(v, 0, 0, sw, sh); g.imageSmoothingEnabled = true; g.drawImage(this.person, 0, 0, sw, sh, 0, 0, W, H); }
    // the person: the picture cut out by the mask, laid on top
    const p = this.pg; p.globalCompositeOperation = "source-over"; p.clearRect(0, 0, W, H); p.drawImage(v, 0, 0, W, H); p.globalCompositeOperation = "destination-in"; p.drawImage(this.maskCanvas, 0, 0, W, H); p.globalCompositeOperation = "source-over";
    g.drawImage(this.person, 0, 0);
  }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.seg?.close(); this.seg = null; this.track.stop(); this.video.pause(); this.video.srcObject = null; }
}

/**
 * Recording a meeting in the host's browser: everyone's picture is drawn onto one canvas, everyone's sound is mixed into one track, and the result is saved in short parts so little is lost if the host's
 * computer fails and each part stays under the storage limit. The rules (layout, the parts, retrying a failed upload, what happens at the end) are here and are tested; the canvas and the media recorder
 * themselves are thin adapters at the bottom, tested in a real browser.
 */
export const WIDTH = 1280, HEIGHT = 720, FPS = 15;
export const VIDEO_BPS = 900_000, AUDIO_BPS = 64_000;
export const SEGMENT_MS = 120_000;
export const MAX_PARTS = 300;
export const BUCKET = "meeting-recordings";
export const partName = (meetingId: string, recordingId: string, part: number) => `${meetingId}/${recordingId}/part-${String(part).padStart(4, "0")}.webm`;

export interface Rect { x: number; y: number; w: number; h: number }
/** where each person goes: an even grid, or, when someone is sharing their screen, that person large on the left and the others in a column */
export function layout(ids: string[], featured: string | null, w = WIDTH, h = HEIGHT, gap = 6): Record<string, Rect> {
  const out: Record<string, Rect> = {}; const n = ids.length; if (!n) return out;
  if (featured && ids.includes(featured) && n > 1) {
    const mainW = Math.round(w * 0.75) - gap; out[featured] = { x: 0, y: 0, w: mainW, h };
    const rest = ids.filter((i) => i !== featured); const colW = w - mainW - gap; const each = Math.floor((h - gap * (rest.length - 1)) / rest.length);
    rest.forEach((id, i) => { out[id] = { x: mainW + gap, y: i * (each + gap), w: colW, h: each }; });
    return out;
  }
  const cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4; const rows = Math.ceil(n / cols);
  const cw = Math.floor((w - gap * (cols - 1)) / cols), ch = Math.floor((h - gap * (rows - 1)) / rows);
  ids.forEach((id, i) => { const r = Math.floor(i / cols), c = i % cols; const inRow = r === rows - 1 ? n - r * cols : cols; const offset = Math.floor(((cols - inRow) * (cw + gap)) / 2); out[id] = { x: c * (cw + gap) + (r === rows - 1 ? offset : 0), y: r * (ch + gap), w: cw, h: ch }; });
  return out;
}
/** a picture of a given size fitted inside a box without stretching it */
export function fit(srcW: number, srcH: number, box: Rect): Rect {
  if (!srcW || !srcH) return box; const s = Math.min(box.w / srcW, box.h / srcH); const w = Math.round(srcW * s), h = Math.round(srcH * s);
  return { x: box.x + Math.floor((box.w - w) / 2), y: box.y + Math.floor((box.h - h) / 2), w, h };
}
export const MIMES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
export const pickMime = (isSupported: (m: string) => boolean): string | null => MIMES.find((m) => { try { return isSupported(m); } catch { return false; } }) ?? null;

export interface Mixer { sync(streams: Map<string, MediaStream>): void; track(): MediaStreamTrack | null; close(): void }
export interface RecorderLike { start(): void; stop(): void; ondataavailable: ((e: { data: Blob }) => void) | null; onstop: (() => void) | null; onerror: ((e: unknown) => void) | null; state: string }
export interface RecorderDeps {
  makeRecorder: () => RecorderLike;
  upload: (part: number, blob: Blob, seconds: number) => Promise<void>;
  /** called about once a second: bring the mixed sound in line with who is here now */
  syncAudio: () => void;
  draw: () => void;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown; clearTimer: (h: unknown) => void;
  onError: (message: string) => void;
  onPart?: (part: number) => void;
  sleep?: (ms: number) => Promise<void>;
}
export interface RecorderOptions { segmentMs?: number; firstPart?: number; retries?: number }

/** cuts the recording into parts and saves each, in order, retrying a part that fails to upload */
export class PartedRecorder {
  private rec: RecorderLike | null = null; private part: number; private tick: unknown = null; private seg: unknown = null; private running = false;
  private queue: Promise<void> = Promise.resolve(); private failed = false;
  readonly segmentMs: number; private retries: number;
  constructor(private d: RecorderDeps, o: RecorderOptions = {}) { this.segmentMs = o.segmentMs ?? SEGMENT_MS; this.part = (o.firstPart ?? 1) - 1; this.retries = o.retries ?? 3; }
  get partsMade() { return this.part; }
  get ok() { return !this.failed; }
  start() {
    if (this.running) return; this.running = true; this.openPart();
    const every = () => { this.d.syncAudio(); this.d.draw(); this.tick = this.d.setTimer(every, 1000 / FPS); }; every();
  }
  private openPart() {
    const r = this.d.makeRecorder(); this.rec = r; const startedAt = this.d.now(); this.part += 1; const n = this.part; const chunks: Blob[] = [];
    r.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    r.onerror = () => this.d.onError("The recorder stopped unexpectedly.");
    r.onstop = () => { const seconds = Math.max(1, Math.min(600, Math.round((this.d.now() - startedAt) / 1000))); if (chunks.length) this.save(n, new Blob(chunks, { type: "video/webm" }), seconds); };
    r.start();
    this.seg = this.d.setTimer(() => { if (!this.running) return; const old = this.rec!; this.openPart(); old.stop(); }, this.segmentMs);      // the next part starts before the last one is closed, so no sound or picture falls between
  }
  private save(part: number, blob: Blob, seconds: number) {
    this.queue = this.queue.then(async () => {
      for (let attempt = 0; attempt <= this.retries; attempt++) {
        try { await this.d.upload(part, blob, seconds); this.d.onPart?.(part); return; }
        catch { if (attempt === this.retries) { this.failed = true; this.d.onError(`Part ${part} of the recording could not be saved.`); return; } await (this.d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(500 * 2 ** attempt); }
      }
    });
  }
  /** stops and waits until every part is saved */
  async stop(): Promise<void> {
    if (!this.running) return this.queue; this.running = false;
    if (this.tick != null) this.d.clearTimer(this.tick); if (this.seg != null) this.d.clearTimer(this.seg);
    const r = this.rec; this.rec = null;
    if (r && r.state !== "inactive") await new Promise<void>((resolve) => { const prev = r.onstop; r.onstop = () => { prev?.(); resolve(); }; r.stop(); });
    await this.queue;
  }
}

// ---------- the browser adapters (tested in a real browser)
export interface TileSource { id: string; name: string; video: HTMLVideoElement | null; showPicture: boolean; sharing: boolean }
export function makeBrowserDeps(opts: { getTiles: () => TileSource[]; getAudio: () => Map<string, MediaStream>; upload: RecorderDeps["upload"]; onError: (m: string) => void; onPart?: (p: number) => void }): { deps: RecorderDeps; dispose: () => void } | null {
  const mime = pickMime((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)); if (!mime) return null;
  const canvas = document.createElement("canvas"); canvas.width = WIDTH; canvas.height = HEIGHT; const g = canvas.getContext("2d")!;
  const AC = (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext); const ac = new AC(); const dest = ac.createMediaStreamDestination();
  const sources = new Map<string, { node: MediaStreamAudioSourceNode; stream: MediaStream }>();
  const stream = new MediaStream([...canvas.captureStream(FPS).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const syncAudio = () => {
    const want = opts.getAudio();
    for (const [id, s] of want) { const have = sources.get(id); if (have && have.stream === s) continue; have?.node.disconnect(); if (s.getAudioTracks().length) { const node = ac.createMediaStreamSource(s); node.connect(dest); sources.set(id, { node, stream: s }); } }
    for (const [id, have] of [...sources]) if (!want.has(id)) { have.node.disconnect(); sources.delete(id); }
  };
  const draw = () => {
    g.fillStyle = "#020617"; g.fillRect(0, 0, WIDTH, HEIGHT);
    const tiles = opts.getTiles(); const shared = tiles.find((t) => t.sharing)?.id ?? null; const rects = layout(tiles.map((t) => t.id), shared);
    for (const t of tiles) {
      const r = rects[t.id]; if (!r) continue; g.fillStyle = "#0f172a"; g.fillRect(r.x, r.y, r.w, r.h);
      const v = t.video;
      if (t.showPicture && v && v.videoWidth > 0 && v.readyState >= 2) { const f = fit(v.videoWidth, v.videoHeight, r); try { g.drawImage(v, f.x, f.y, f.w, f.h); } catch { /* a frame that is not ready is skipped */ } }
      else { g.fillStyle = "#334155"; g.beginPath(); g.arc(r.x + r.w / 2, r.y + r.h / 2, Math.min(r.w, r.h) / 6, 0, Math.PI * 2); g.fill(); g.fillStyle = "#e2e8f0"; g.font = `${Math.round(Math.min(r.w, r.h) / 7)}px sans-serif`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText((t.name.trim()[0] ?? "?").toUpperCase(), r.x + r.w / 2, r.y + r.h / 2); }
      g.textAlign = "left"; g.textBaseline = "alphabetic"; g.font = "16px sans-serif"; const label = t.name.slice(0, 40); const tw = g.measureText(label).width + 16; g.fillStyle = "rgba(0,0,0,0.6)"; g.fillRect(r.x + 8, r.y + r.h - 30, tw, 24); g.fillStyle = "#fff"; g.fillText(label, r.x + 16, r.y + r.h - 12);
    }
  };
  const deps: RecorderDeps = {
    makeRecorder: () => new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS }) as unknown as RecorderLike,
    upload: opts.upload, syncAudio, draw, now: () => Date.now(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h as never), onError: opts.onError, onPart: opts.onPart,
  };
  void ac.resume().catch(() => {});
  return { deps, dispose: () => { for (const s of sources.values()) s.node.disconnect(); sources.clear(); stream.getTracks().forEach((t) => t.stop()); void ac.close().catch(() => {}); } };
}

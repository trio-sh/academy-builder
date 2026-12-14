import { describe, it, expect, vi } from "vitest";
import { BUCKET, FPS, HEIGHT, PartedRecorder, WIDTH, fit, layout, partName, pickMime, type RecorderDeps, type RecorderLike } from "@/lib/meeting/recorder";

const M = "3f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f01", R = "9a8b7c6d-1b2d-4c3e-8f4a-5b6c7d8e9f02";

describe("where each person goes", () => {
  const inside = (r: { x: number; y: number; w: number; h: number }) => r.x >= 0 && r.y >= 0 && r.x + r.w <= WIDTH && r.y + r.h <= HEIGHT && r.w > 0 && r.h > 0;
  const overlap = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  it("puts everyone inside the picture, nobody on top of anybody, for any number up to twelve", () => {
    for (let n = 1; n <= 12; n++) { const ids = Array.from({ length: n }, (_, i) => `p${i}`); const L = layout(ids, null); expect(Object.keys(L).length).toBe(n); for (const id of ids) expect(inside(L[id]), `${n} ${id}`).toBe(true); for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) expect(overlap(L[ids[i]], L[ids[j]]), `${n} ${i}/${j}`).toBe(false); }
  });
  it("one person fills the picture; two sit side by side", () => { const one = layout(["a"], null)["a"]; expect(one).toEqual({ x: 0, y: 0, w: WIDTH, h: HEIGHT }); const two = layout(["a", "b"], null); expect(two.a.y).toBe(two.b.y); expect(two.a.x).toBeLessThan(two.b.x); });
  it("someone sharing their screen is shown large with the others in a column", () => {
    const L = layout(["a", "b", "c"], "b"); expect(L.b.w).toBeGreaterThan(WIDTH * 0.7); expect(L.b.w).toBeLessThan(WIDTH * 0.8); expect(L.a.x).toBeGreaterThan(L.b.x + L.b.w - 1); expect(L.c.x).toBe(L.a.x); expect(L.c.y).toBeGreaterThan(L.a.y);
    for (const id of ["a", "b", "c"]) expect(inside(L[id])).toBe(true); expect(layout(["a"], "a")).toEqual(layout(["a"], null)); expect(layout(["a", "b"], "zzz")).toEqual(layout(["a", "b"], null)); expect(layout([], null)).toEqual({});
  });
  it("fits a picture inside its box without stretching it", () => { const f = fit(1920, 1080, { x: 10, y: 20, w: 400, h: 400 }); expect(f.w / f.h).toBeCloseTo(16 / 9, 1); expect(f.w).toBe(400); expect(f.y).toBeGreaterThan(20); expect(fit(0, 0, { x: 1, y: 2, w: 3, h: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 }); });
});

describe("names and formats", () => {
  it("the file name is exactly what the storage rule expects", () => { expect(partName(M, R, 1)).toBe(`${M}/${R}/part-0001.webm`); expect(partName(M, R, 300)).toBe(`${M}/${R}/part-0300.webm`); expect(BUCKET).toBe("meeting-recordings"); expect(partName(M, R, 1)).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/part-\d{4}\.webm$/); });
  it("picks the first format the browser can make, and none if it can make none", () => { expect(pickMime(() => true)).toBe("video/webm;codecs=vp9,opus"); expect(pickMime((m) => m === "video/webm")).toBe("video/webm"); expect(pickMime(() => false)).toBeNull(); expect(pickMime(() => { throw new Error("x"); })).toBeNull(); });
});

class FakeRec implements RecorderLike {
  static all: FakeRec[] = []; static madeWhenStopped: number[] = []; state = "inactive"; ondataavailable: any = null; onstop: any = null; onerror: any = null; data = 1000;
  constructor() { FakeRec.all.push(this); }
  start() { this.state = "recording"; }
  stop() { FakeRec.madeWhenStopped.push(FakeRec.all.length); this.state = "inactive"; this.ondataavailable?.({ data: new Blob([new Uint8Array(this.data)]) }); this.onstop?.(); }
}
function rig(over: Partial<RecorderDeps> = {}, opts = {}) {
  FakeRec.all = []; FakeRec.madeWhenStopped = []; const timers: { fn: () => void; ms: number; id: number; live: boolean }[] = []; let t = 1_000_000; const uploads: { part: number; bytes: number; seconds: number }[] = []; const errors: string[] = []; let draws = 0, syncs = 0;
  const deps: RecorderDeps = {
    makeRecorder: () => new FakeRec(), upload: async (part, blob, seconds) => { uploads.push({ part, bytes: blob.size, seconds }); }, syncAudio: () => { syncs++; }, draw: () => { draws++; }, now: () => t,
    setTimer: (fn, ms) => { const x = { fn, ms, id: timers.length, live: true }; timers.push(x); return x.id; }, clearTimer: (h) => { const x = timers[h as number]; if (x) x.live = false; }, onError: (m) => errors.push(m), sleep: async () => {}, ...over };
  const r = new PartedRecorder(deps, { segmentMs: 120_000, ...opts });
  const fire = (ms: number) => { const x = timers.filter((y) => y.live && y.ms === ms).at(-1); if (!x) throw new Error("no timer " + ms); x.live = false; x.fn(); };
  return { r, uploads, errors, timers, advance: (ms: number) => { t += ms; }, fireSegment: () => fire(120_000), stats: () => ({ draws, syncs }) };
}
describe("the parts", () => {
  it("draws and syncs sound about fifteen times a second while it runs, and not after it stops", async () => {
    const { r, timers, stats } = rig(); r.start(); expect(stats()).toEqual({ draws: 1, syncs: 1 }); const tick = timers.find((x) => x.ms === 1000 / FPS)!; expect(tick).toBeTruthy(); tick.live = false; tick.fn(); expect(stats().draws).toBe(2);
    await r.stop(); const after = timers.filter((x) => x.ms === 1000 / FPS && x.live); expect(after.length).toBe(0);
  });
  it("cuts a new part every two minutes, starts the next before closing the last, numbers them in order, and saves each with its length", async () => {
    const { r, uploads, advance, fireSegment } = rig(); r.start(); expect(FakeRec.all.length).toBe(1);
    advance(120_000); fireSegment(); expect(FakeRec.all.length).toBe(2); expect(FakeRec.all[1].state).toBe("recording");        // the next part is already recording
    advance(120_000); fireSegment(); advance(45_000); await r.stop();
    expect(FakeRec.madeWhenStopped.slice(0, 2)).toEqual([2, 3]);                   // each part was closed only after the next one had begun
    await new Promise((x) => setTimeout(x, 0)); expect(uploads.map((u) => [u.part, u.seconds])).toEqual([[1, 120], [2, 120], [3, 45]]); expect(uploads.every((u) => u.bytes === 1000)).toBe(true); expect(r.partsMade).toBe(3);
  });
  it("can carry on from a part number (the host's page was reloaded)", async () => { const { r, uploads, advance } = rig({}, { firstPart: 4 }); r.start(); advance(10_000); await r.stop(); expect(uploads.map((u) => u.part)).toEqual([4]); });
  it("saves parts one at a time in order, even when one is slow", async () => {
    const order: string[] = []; let release!: () => void; const gate = new Promise<void>((x) => { release = x; });
    const { r, advance, fireSegment } = rig({ upload: async (p) => { order.push(`start${p}`); if (p === 1) await gate; order.push(`end${p}`); } }); r.start(); advance(120_000); fireSegment(); advance(5_000);
    const done = r.stop(); await new Promise((x) => setTimeout(x, 5)); expect(order).toEqual(["start1"]); release(); await done; expect(order).toEqual(["start1", "end1", "start2", "end2"]);
  });
  it("tries a failed upload again, up to three more times, then says so and goes on with the next part", async () => {
    let tries = 0; const { r, errors, uploads, advance, fireSegment } = rig({ upload: async (p, b, s) => { if (p === 1) { tries++; throw new Error("network"); } uploads2.push([p, b.size, s]); } }); const uploads2: any[] = [];
    r.start(); advance(120_000); fireSegment(); advance(10_000); await r.stop(); expect(tries).toBe(4); expect(errors).toEqual(["Part 1 of the recording could not be saved."]); expect(uploads2.map((u) => u[0])).toEqual([2]); expect(r.ok).toBe(false); void uploads;
    let n = 0; const ok = rig({ upload: async () => { if (n++ < 2) throw new Error("blip"); } }); ok.r.start(); ok.advance(5000); await ok.r.stop(); expect(ok.errors).toEqual([]); expect(ok.r.ok).toBe(true);
  });
  it("a part with nothing in it is not saved; stopping twice or before starting is harmless", async () => {
    const { r, uploads, advance } = rig(); r.start(); FakeRec.all[0].data = 0; const orig = FakeRec.prototype.stop; FakeRec.prototype.stop = function (this: FakeRec) { this.state = "inactive"; this.onstop?.(); }; advance(5000); await r.stop(); FakeRec.prototype.stop = orig;
    expect(uploads).toEqual([]); await r.stop(); const fresh = rig(); await fresh.r.stop();
  });
  it("reports a recorder error", () => { const { r, errors } = rig(); r.start(); FakeRec.all[0].onerror({}); expect(errors).toEqual(["The recorder stopped unexpectedly."]); void vi; });
  it("part lengths are kept between one second and ten minutes, whatever the clock says", async () => { const { r, uploads, advance } = rig(); r.start(); advance(0); await r.stop(); expect(uploads[0].seconds).toBe(1); const long = rig(); long.r.start(); long.advance(5_000_000); await long.r.stop(); expect(long.uploads[0].seconds).toBe(600); });
});

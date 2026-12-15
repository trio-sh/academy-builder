import { describe, it, expect } from "vitest";
import { DEFAULT_PREFS, LEVELS, Pacer, alphaFor, loadPrefs, maskToPixels, radiusFor, savePrefs } from "@/lib/meeting/blur";
import { actionFor, SHORTCUTS } from "@/lib/meeting/shortcuts";

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };

describe("strength", () => {
  it("strong is blurrier than light, and both scale with the picture's width", () => { expect(radiusFor("strong")).toBeGreaterThan(radiusFor("light")); expect(radiusFor("strong", 1280)).toBe(2 * radiusFor("strong", 640)); expect(radiusFor("light", 100)).toBeGreaterThan(0); expect(LEVELS).toEqual(["light", "strong"]); });
});
describe("what is remembered", () => {
  it("keeps on or off and the strength between meetings, and falls back to off and strong for anything odd", () => {
    const s = memory(); expect(loadPrefs(s)).toEqual(DEFAULT_PREFS); expect(DEFAULT_PREFS).toEqual({ on: false, level: "strong" });
    savePrefs({ on: true, level: "light" }, s); expect(loadPrefs(s)).toEqual({ on: true, level: "light" });
    for (const v of ["nope", "null", "{}", JSON.stringify({ on: "yes", level: "huge" }), JSON.stringify({ on: 1, level: null })]) { s.m.set("t3a-blur", v); expect(loadPrefs(s), v).toEqual({ on: false, level: "strong" }); }
    savePrefs({ on: true, level: "huge" as never }, s); expect(loadPrefs(s)).toEqual({ on: true, level: "strong" });
    const boom = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } }; expect(loadPrefs(boom)).toEqual(DEFAULT_PREFS); expect(() => savePrefs({ on: true, level: "light" }, boom)).not.toThrow(); expect(loadPrefs(null)).toEqual(DEFAULT_PREFS);
  });
});
describe("the edge of the person", () => {
  it("shows none of the real picture where it is sure of the background, all where it is sure of the person, and eases between", () => {
    expect(alphaFor(0)).toBe(0); expect(alphaFor(0.2)).toBe(0); expect(alphaFor(0.35)).toBe(0); expect(alphaFor(0.65)).toBe(255); expect(alphaFor(0.9)).toBe(255); expect(alphaFor(1)).toBe(255); expect(alphaFor(0.5)).toBe(128);
    let prev = -1; for (let c = 0; c <= 1.0001; c += 0.02) { const a = alphaFor(c); expect(a).toBeGreaterThanOrEqual(prev); prev = a; }
    for (const bad of [NaN, Infinity, -Infinity, -3, 7]) expect([0, 255]).toContain(alphaFor(bad));
  });
  it("writes a mask into white pixels with that alpha, and never past the end of either", () => {
    const out = new Uint8ClampedArray(4 * 4); maskToPixels([0, 0.5, 1, 0.9], out); expect(Array.from(out)).toEqual([255, 255, 255, 0, 255, 255, 255, 128, 255, 255, 255, 255, 255, 255, 255, 255]);
    const small = new Uint8ClampedArray(8); maskToPixels([1, 1, 1, 1, 1, 1], small); expect(Array.from(small)).toEqual([255, 255, 255, 255, 255, 255, 255, 255]); const none = new Uint8ClampedArray(8); maskToPixels([], none); expect(Array.from(none)).toEqual(new Array(8).fill(0));
  });
});
describe("keeping up on a slow computer", () => {
  const feed = (p: Pacer, ms: number, n = 20) => { for (let i = 0; i < n; i++) p.record(ms); };
  it("runs the model on every picture while it keeps up", () => { const p = new Pacer(50, 20); feed(p, 30); expect([p.every, p.slow]).toEqual([1, false]); expect([0, 1, 2].map((f) => p.shouldSegment(f))).toEqual([true, true, true]); });
  it("runs it on fewer pictures when it cannot, up to one in four, then says it is too slow", () => {
    const p = new Pacer(50, 20); feed(p, 80); expect(p.every).toBe(2); feed(p, 80); expect(p.every).toBe(3); feed(p, 80); expect(p.every).toBe(4); expect(p.slow).toBe(false); feed(p, 80); expect(p.slow).toBe(true); expect(p.every).toBe(4);
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((f) => p.shouldSegment(f))).toEqual([true, false, false, false, true, false, false, false, true]);
  });
  it("goes back to every picture when the computer recovers, and does not judge on too few readings", () => {
    const p = new Pacer(50, 20); feed(p, 80); feed(p, 80); expect(p.every).toBe(3); feed(p, 10); expect(p.every).toBe(2); feed(p, 10); expect([p.every, p.slow]).toEqual([1, false]);
    const q = new Pacer(50, 20); feed(q, 500, 19); expect(q.every).toBe(1);
  });
});
describe("the keyboard", () => {
  it("B turns the blur on or off, but not while typing or with a modifier", () => {
    expect(actionFor({ key: "b" })).toBe("blur"); expect(actionFor({ key: "B" })).toBe("blur"); expect(actionFor({ key: "b", ctrlKey: true })).toBeNull(); expect(actionFor({ key: "b", target: { tagName: "INPUT" } })).toBeNull();
    expect(SHORTCUTS.map((s) => s.key)).toContain("b"); expect(new Set(SHORTCUTS.map((s) => s.key)).size).toBe(SHORTCUTS.length);
  });
});

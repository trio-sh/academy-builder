import { describe, it, expect } from "vitest";
import { zoneOffsetMinutes, wallToInstant, occurrences, formatIn, formatWhen, reminderState, buildIcs, fold, MAX_OCCURRENCES } from "@/lib/meeting/schedule";
import { classify, step, newTracker, planFor, worst, readStats, PLANS } from "@/lib/meeting/quality";
import { levelOf, nextSpeaker, newSpeaker, HOLD_MS } from "@/lib/meeting/speaker";
import { actionFor } from "@/lib/meeting/shortcuts";
import { arrange, galleryColumns, isReaction, REACTIONS } from "@/lib/meeting/layout";

describe("time zones, from the browser's own rules", () => {
  it("knows the offset of a zone at an instant, including across a clock change", () => {
    expect(zoneOffsetMinutes(new Date("2027-01-15T12:00:00Z"), "Europe/London")).toBe(0);
    expect(zoneOffsetMinutes(new Date("2027-07-15T12:00:00Z"), "Europe/London")).toBe(60);
    expect(zoneOffsetMinutes(new Date("2027-01-15T12:00:00Z"), "America/New_York")).toBe(-300);
    expect(zoneOffsetMinutes(new Date("2027-07-15T12:00:00Z"), "America/New_York")).toBe(-240);
    expect(zoneOffsetMinutes(new Date("2027-01-15T12:00:00Z"), "Asia/Kolkata")).toBe(330);
  });
  it("turns a wall clock time in a zone into the right instant", () => {
    expect(wallToInstant(2027, 1, 15, 14, 0, "Europe/London").toISOString()).toBe("2027-01-15T14:00:00.000Z");
    expect(wallToInstant(2027, 7, 15, 14, 0, "Europe/London").toISOString()).toBe("2027-07-15T13:00:00.000Z");
    expect(wallToInstant(2027, 1, 15, 9, 30, "America/New_York").toISOString()).toBe("2027-01-15T14:30:00.000Z");
    expect(wallToInstant(2027, 1, 15, 9, 0, "Asia/Kolkata").toISOString()).toBe("2027-01-15T03:30:00.000Z");
  });
  it("handles the hour that does not exist and the hour that happens twice", () => {
    // London springs forward on 28 March 2027: 01:30 does not exist; New York falls back on 7 Nov 2027: 01:30 happens twice
    expect(zoneOffsetMinutes(wallToInstant(2027, 3, 28, 1, 30, "Europe/London"), "Europe/London")).toBe(60);
    const t = wallToInstant(2027, 11, 7, 1, 30, "America/New_York");
    expect([-240, -300]).toContain(zoneOffsetMinutes(t, "America/New_York"));
  });
});

describe("recurring meetings keep their clock time in the organiser's zone", () => {
  const wall = (tz: string, d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  it("every week at 14:00 London stays 14:00 London through the spring change, while its UTC time moves", () => {
    const occ = occurrences({ date: "2027-03-16", time: "14:00" }, "Europe/London", "weekly", 5);      // 16, 23, 30 Mar (after the 28th), 6, 13 Apr
    expect(occ.map((d) => wall("Europe/London", d))).toEqual(["14:00", "14:00", "14:00", "14:00", "14:00"]);
    expect(occ[1].toISOString()).toBe("2027-03-23T14:00:00.000Z"); expect(occ[2].toISOString()).toBe("2027-03-30T13:00:00.000Z");
  });
  it("daily, every two weeks and monthly step correctly, and monthly keeps the end of short months", () => {
    expect(occurrences({ date: "2027-01-30", time: "10:00" }, "UTC", "daily", 3).map((d) => d.toISOString().slice(0, 10))).toEqual(["2027-01-30", "2027-01-31", "2027-02-01"]);
    expect(occurrences({ date: "2027-01-05", time: "10:00" }, "UTC", "biweekly", 3).map((d) => d.toISOString().slice(0, 10))).toEqual(["2027-01-05", "2027-01-19", "2027-02-02"]);
    expect(occurrences({ date: "2027-01-31", time: "10:00" }, "UTC", "monthly", 4).map((d) => d.toISOString().slice(0, 10))).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
    expect(occurrences({ date: "2027-11-30", time: "10:00" }, "UTC", "monthly", 3).map((d) => d.toISOString().slice(0, 10))).toEqual(["2027-11-30", "2027-12-30", "2028-01-30"]);
  });
  it("once is one; and a series is never longer than the limit", () => {
    expect(occurrences({ date: "2027-01-05", time: "10:00" }, "UTC", "none", 9).length).toBe(1);
    expect(occurrences({ date: "2027-01-05", time: "10:00" }, "UTC", "daily", 999).length).toBe(MAX_OCCURRENCES);
    expect(occurrences({ date: "2027-01-05", time: "10:00" }, "UTC", "daily", 0).length).toBe(1);
  });
  it("each start is strictly later than the one before (what the database demands)", () => {
    for (const rec of ["daily", "weekly", "biweekly", "monthly"] as const) { const o = occurrences({ date: "2027-03-26", time: "01:30" }, "Europe/London", rec, 10); for (let i = 1; i < o.length; i++) expect(o[i] > o[i - 1]).toBe(true); }
  });
});

describe("showing a time to the person looking", () => {
  it("in their zone, and the organiser's when it differs", () => {
    const t = "2027-01-15T19:00:00Z";
    expect(formatIn(t, "America/New_York")).toMatch(/14:00/); expect(formatIn(t, "Europe/London")).toMatch(/19:00/);
    expect(formatWhen(t, "Europe/London", "America/New_York")).toMatch(/19:00.*14:00.*for the organiser/);
    expect(formatWhen(t, "Europe/London", "Europe/London")).not.toMatch(/organiser/);
    expect(formatWhen(t, "Europe/London", null)).not.toMatch(/organiser/);
  });
  it("tells a person when a meeting is soon, on, or over", () => {
    const s = "2027-01-15T19:00:00Z"; const at = (m: number) => new Date(Date.parse(s) + m * 60000);
    expect(reminderState(null, null)).toBe("later");
    expect(reminderState(s, 30, at(-60))).toBe("later"); expect(reminderState(s, 30, at(-15))).toBe("soon"); expect(reminderState(s, 30, at(-3))).toBe("soon");
    expect(reminderState(s, 30, at(-1))).toBe("now"); expect(reminderState(s, 30, at(10))).toBe("now"); expect(reminderState(s, 30, at(30))).toBe("over");
    expect(reminderState(s, null, at(59))).toBe("now"); expect(reminderState(s, null, at(60))).toBe("over");
  });
});

describe("the calendar file", () => {
  const ev = { uid: "abc", start: "2027-03-16T14:00:00Z", durationMin: 45, title: "Board; briefing, with notes", description: "Line one\nLine two", url: "https://the3rdacademy.com/meet/abc", organiserTz: "Europe/London" };
  const ics = buildIcs([ev, { ...ev, uid: "def", start: "2027-03-23T14:00:00Z" }], new Date("2027-01-01T00:00:00Z"));
  it("is a valid calendar with CRLF line ends, one event per meeting, in UTC", () => {
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true); expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.match(/BEGIN:VEVENT/g)!.length).toBe(2); expect(ics).toContain("DTSTART:20270316T140000Z"); expect(ics).toContain("DTEND:20270316T144500Z"); expect(ics).toContain("DTSTAMP:20270101T000000Z");
    expect(ics.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(ics).toContain("UID:abc@the3rdacademy.com"); expect(ics).toContain("UID:def@the3rdacademy.com");
  });
  it("escapes what the format reserves and carries the join link", () => {
    expect(ics).toContain("SUMMARY:Board\\; briefing\\, with notes");
    expect(ics.replace(/\r\n /g, "")).toContain("Line one\\nLine two\\nJoin: https://the3rdacademy.com/meet/abc\\nOrganiser's time zone: Europe/London");
    expect(ics).toContain("URL:https://the3rdacademy.com/meet/abc");
  });
  it("asks the calendar to remind 15 minutes before", () => { expect(ics).toContain("BEGIN:VALARM"); expect(ics).toContain("TRIGGER:-PT15M"); });
  it("never lets a title forge extra lines", () => {
    for (const title of ["x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:injected", "x\rBEGIN:VEVENT\rSUMMARY:injected", "x\nBEGIN:VEVENT\nSUMMARY:injected"]) {
      const lines = buildIcs([{ ...ev, title }]).split("\r\n");
      expect(lines.filter((l) => l === "BEGIN:VEVENT").length).toBe(1); expect(lines.filter((l) => l.startsWith("SUMMARY:")).length).toBe(1);
    }
  });
  it("folds long lines at 75 bytes, never inside a character", () => {
    const long = fold("DESCRIPTION:" + "é".repeat(100));
    for (const part of long.split("\r\n")) expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    expect(long.replace(/\r\n /g, "")).toBe("DESCRIPTION:" + "é".repeat(100));
    expect(fold("short")).toBe("short");
  });
});

describe("connection quality", () => {
  it("classifies a reading", () => {
    expect(classify({ rttMs: 40, lossPct: 0, outKbps: 2500 })).toBe("good");
    expect(classify({ rttMs: 250, lossPct: 0, outKbps: 2500 })).toBe("fair"); expect(classify({ rttMs: 40, lossPct: 3, outKbps: 2500 })).toBe("fair");
    expect(classify({ rttMs: 450, lossPct: 0, outKbps: 2500 })).toBe("poor"); expect(classify({ rttMs: 40, lossPct: 8, outKbps: 2500 })).toBe("poor"); expect(classify({ rttMs: 40, lossPct: 0, outKbps: 200 })).toBe("poor");
    expect(classify({ rttMs: 900, lossPct: 0, outKbps: 2500 })).toBe("bad"); expect(classify({ rttMs: 40, lossPct: 20, outKbps: 2500 })).toBe("bad"); expect(classify({ rttMs: 40, lossPct: 0, outKbps: 80 })).toBe("bad");
    expect(classify({ rttMs: null, lossPct: null, outKbps: null })).toBe("good");
  });
  it("lowers after two worse readings in a row, raises one step after four better ones, and does not flap", () => {
    let t = newTracker();
    t = step(t, "poor"); expect(t.level).toBe("good"); t = step(t, "poor"); expect(t.level).toBe("poor");
    t = step(t, "good"); t = step(t, "good"); t = step(t, "good"); expect(t.level).toBe("poor"); t = step(t, "good"); expect(t.level).toBe("fair");
    let f = newTracker(); for (const r of ["poor", "good", "poor", "good", "poor", "good"] as const) f = step(f, r); expect(f.level).toBe("good");
  });
  it("sends less as the connection gets worse, and pauses video only at the worst", () => {
    const b = ["good", "fair", "poor", "bad"] as const;
    for (let i = 1; i < 4; i++) { expect(PLANS[b[i]].maxBitrate).toBeLessThan(PLANS[b[i - 1]].maxBitrate); expect(PLANS[b[i]].scaleDown).toBeGreaterThan(PLANS[b[i - 1]].scaleDown); }
    expect(b.map((q) => planFor(q).videoOn)).toEqual([true, true, true, false]);
  });
  it("the weakest link decides what is sent", () => { expect(worst(["good", "poor", "fair"])).toBe("poor"); expect(worst([])).toBe("good"); expect(worst(["bad", "good"])).toBe("bad"); });
  it("reads a statistics report", () => {
    const rows = [{ type: "candidate-pair", nominated: true, currentRoundTripTime: 0.12, availableOutgoingBitrate: 800000 }, { type: "inbound-rtp", kind: "video", packetsLost: 5, packetsReceived: 195 }, { type: "inbound-rtp", kind: "audio", packetsLost: 5, packetsReceived: 95 }];
    const s = readStats({ forEach: (cb) => rows.forEach(cb) });
    expect(s.rttMs).toBeCloseTo(120); expect(s.outKbps).toBe(800); expect(s.lossPct).toBeCloseTo(10 / 300 * 100);
    expect(readStats({ forEach: () => {} })).toEqual({ rttMs: null, lossPct: null, outKbps: null });
  });
});

describe("who is speaking", () => {
  it("measures loudness from audio samples", () => { expect(levelOf(new Uint8Array(100).fill(128))).toBe(0); expect(levelOf(Uint8Array.from({ length: 100 }, (_, i) => (i % 2 ? 228 : 28)))).toBeGreaterThan(0.5); expect(levelOf([])).toBe(0); });
  it("picks the loudest above the threshold and nobody in silence", () => {
    let s = newSpeaker(); s = nextSpeaker(s, { a: 0.01, b: 0.02 }, 0); expect(s.current).toBeNull();
    s = nextSpeaker(s, { a: 0.1, b: 0.3 }, 100); expect(s.current).toBe("b");
  });
  it("does not jump between people unless someone is clearly louder", () => {
    let s = nextSpeaker(newSpeaker(), { a: 0.2, b: 0.05 }, 0);
    s = nextSpeaker(s, { a: 0.2, b: 0.25 }, 50); expect(s.current).toBe("a"); s = nextSpeaker(s, { a: 0.2, b: 0.5 }, 100); expect(s.current).toBe("b");
  });
  it("holds the highlight briefly after someone stops, then lets go", () => {
    let s = nextSpeaker(newSpeaker(), { a: 0.3 }, 0); s = nextSpeaker(s, { a: 0 }, 400); expect(s.current).toBe("a");
    s = nextSpeaker(s, { a: 0 }, HOLD_MS + 100); expect(s.current).toBeNull();
  });
  it("lets go of someone who has left", () => { let s = nextSpeaker(newSpeaker(), { a: 0.3 }, 0); s = nextSpeaker(s, {}, 100); expect(s.current).toBeNull(); });
});

describe("keyboard shortcuts", () => {
  it("M, V, H, F and G, in either case", () => {
    expect(actionFor({ key: "m" })).toBe("mute"); expect(actionFor({ key: "M" })).toBe("mute"); expect(actionFor({ key: "v" })).toBe("camera"); expect(actionFor({ key: "h" })).toBe("hand");
    expect(actionFor({ key: "f" })).toBe("fullscreen"); expect(actionFor({ key: "g" })).toBe("view"); expect(actionFor({ key: "x" })).toBeNull();
  });
  it("never while typing, never with a modifier, never on a held key", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) expect(actionFor({ key: "m", target: { tagName: tag } })).toBeNull();
    expect(actionFor({ key: "m", target: { tagName: "DIV", isContentEditable: true } })).toBeNull();
    expect(actionFor({ key: "m", ctrlKey: true })).toBeNull(); expect(actionFor({ key: "m", metaKey: true })).toBeNull(); expect(actionFor({ key: "m", altKey: true })).toBeNull();
    expect(actionFor({ key: "m", repeat: true })).toBeNull(); expect(actionFor({ key: "m", target: { tagName: "BUTTON" } })).toBe("mute");
  });
});

describe("gallery and speaker views", () => {
  const tiles = [{ id: "me", self: true }, { id: "a" }, { id: "b" }, { id: "c" }];
  it("gallery shows everyone alike", () => { expect(arrange(tiles, { view: "gallery", pinned: "a", active: "b" })).toEqual({ main: null, strip: tiles }); });
  it("speaker view: the pinned person, else a screen share, else the active speaker, else the first other person", () => {
    expect(arrange(tiles, { view: "speaker", pinned: "c", active: "b" }).main!.id).toBe("c");
    expect(arrange([...tiles.slice(0, 3), { id: "c", sharing: true }], { view: "speaker", pinned: null, active: "b" }).main!.id).toBe("c");
    expect(arrange(tiles, { view: "speaker", pinned: null, active: "b" }).main!.id).toBe("b");
    expect(arrange(tiles, { view: "speaker", pinned: null, active: null }).main!.id).toBe("a");
    expect(arrange(tiles, { view: "speaker", pinned: "gone", active: "b" }).main!.id).toBe("b");
  });
  it("the strip is everyone else, and alone you are just yourself", () => {
    expect(arrange(tiles, { view: "speaker", pinned: "a", active: null }).strip.map((t) => t.id)).toEqual(["me", "b", "c"]);
    expect(arrange([tiles[0]], { view: "speaker", pinned: null, active: null })).toEqual({ main: null, strip: [tiles[0]] });
  });
  it("columns grow with the number of people; reactions come from a fixed list", () => {
    expect([1, 2, 3, 4, 5, 6].map(galleryColumns)).toEqual([1, 2, 2, 2, 3, 3]);
    for (const r of REACTIONS) expect(isReaction(r)).toBe(true);
    for (const bad of ["<script>", "x", 5, null, "👍👍"]) expect(isReaction(bad)).toBe(false);
  });
});

describe("bigger calls send lighter video to each person", () => {
  it("the upload budget is shared among the people sent to; big calls shrink the picture and slow the frames; nothing exceeds the plan; video stays off at the worst level", async () => {
    const { planFor, PLANS, UPLOAD_BUDGET_BPS, sizeBucket } = await import("../lib/meeting/quality");
    expect(planFor("good", 1)).toEqual(PLANS.good);
    expect(planFor("good", 3).maxBitrate).toBe(800_000);
    expect(planFor("good", 11).maxBitrate).toBe(Math.floor(UPLOAD_BUDGET_BPS / 11));
    expect(planFor("good", 11).scaleDown).toBe(2); expect(planFor("good", 5).scaleDown).toBe(1.5); expect(planFor("good", 11).maxFps).toBe(15);
    for (let n = 1; n <= 11; n++) for (const q of ["good", "fair", "poor"] as const) expect(planFor(q, n).maxBitrate).toBeLessThanOrEqual(PLANS[q].maxBitrate);
    for (let n = 1; n < 11; n++) expect(planFor("good", n + 1).maxBitrate).toBeLessThanOrEqual(planFor("good", n).maxBitrate);
    expect(planFor("bad", 11)).toEqual(PLANS.bad);
    expect([1, 3, 4, 6, 7, 11].map(sizeBucket)).toEqual([0, 0, 1, 1, 2, 2]);
  });
  it("a gallery of up to twelve fits in at most four columns", async () => {
    const { galleryColumns } = await import("../lib/meeting/layout");
    expect([1, 2, 4, 5, 9, 10, 12].map(galleryColumns)).toEqual([1, 2, 2, 3, 3, 4, 4]);
  });
});

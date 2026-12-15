/**
 * Choosing the ad to show (src/lib/ads/select.ts): the hard rules (an ineligible ad is never returned), the choice among the rest (audience, topic, priority, click-through rate, frequency,
 * rotation), exploration, and that the same context and seed always give the same answer. Pure functions: no browser, no clock, no random of their own.
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS, audienceMatch, eligibleAds, fitness, ineligibleReason, isEligible, seededRng, selectAd, smoothedCtr, topicMatch, type AdRecord, type Context } from "@/lib/ads/select";

const NOW = Date.parse("2027-03-10T12:00:00Z");
let n = 0;
const ad = (o: Partial<AdRecord> = {}): AdRecord => ({
  ad_id: `ad-${String(++n).padStart(3, "0")}`, headline: "Headline", line: "A line.", button_label: "Go", link: "/platform", image_url: null, image_alt: null,
  audience: "both", topics: [], placements: [], format: "inline", priority: 50, status: "active", starts_at: null, ends_at: null, max_impressions: null, views: 0, clicks: 0, ...o,
});
const ctx = (o: Partial<Context> = {}): Context => ({ now: NOW, viewer: "visitor", lean: "neutral", topic: "home", format: "inline", placement: "home-end", freq: {}, recent: [], rng: seededRng(1), ...o });
const noExplore = { ...DEFAULTS, exploreRate: 0 };

describe("the random generator", () => {
  it("gives the same run of numbers for the same seed and a different run for another", () => {
    const run = (s: number) => { const r = seededRng(s); return Array.from({ length: 8 }, () => r()); };
    expect(run(7)).toEqual(run(7)); expect(run(7)).not.toEqual(run(8));
    for (const x of run(99)) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThan(1); }
  });
});

describe("the hard rules: an ad that breaks one is never returned", () => {
  const reason = (a: Partial<AdRecord>, c: Partial<Context> = {}) => ineligibleReason(ad(a), ctx(c));
  it("status: only an active ad", () => {
    expect(reason({ status: "draft" })).toBe("status"); expect(reason({ status: "paused" })).toBe("status"); expect(reason({ status: "active" })).toBeNull();
  });
  it("dates: not before it starts, not once it has ended (the end itself is already over)", () => {
    expect(reason({ starts_at: new Date(NOW + 1).toISOString() })).toBe("not-started");
    expect(reason({ starts_at: new Date(NOW).toISOString() })).toBeNull();
    expect(reason({ ends_at: new Date(NOW).toISOString() })).toBe("ended");
    expect(reason({ ends_at: new Date(NOW + 1).toISOString() })).toBeNull();
    expect(reason({ starts_at: new Date(NOW - 5).toISOString(), ends_at: new Date(NOW + 5).toISOString() })).toBeNull();
  });
  it("impression cap: not once its views have reached the cap", () => {
    expect(reason({ max_impressions: 100, views: 100 })).toBe("impression-cap"); expect(reason({ max_impressions: 100, views: 101 })).toBe("impression-cap");
    expect(reason({ max_impressions: 100, views: 99 })).toBeNull(); expect(reason({ max_impressions: null, views: 1e9 })).toBeNull();
  });
  it("format: an inline ad is not a pop-up and a pop-up is not inline; one for both is either", () => {
    expect(reason({ format: "popup" }, { format: "inline" })).toBe("format"); expect(reason({ format: "inline" }, { format: "popup", placement: "popup" })).toBe("format");
    expect(reason({ format: "both" }, { format: "popup", placement: "popup" })).toBeNull(); expect(reason({ format: "both" })).toBeNull();
  });
  it("place: an ad limited to some places shows only there (the pop-up counts as a place)", () => {
    expect(reason({ placements: ["platform-end"] }, { placement: "home-end" })).toBe("placement"); expect(reason({ placements: ["home-end", "platform-end"] }, { placement: "home-end" })).toBeNull();
    expect(reason({ format: "both", placements: ["home-end"] }, { format: "popup", placement: "popup" })).toBe("placement"); expect(reason({ format: "both", placements: ["popup"] }, { format: "popup", placement: "popup" })).toBeNull();
    expect(reason({ placements: [] }, { placement: "help-end" })).toBeNull();
  });
  it("audience: a signed-in candidate never gets an employer ad, and a signed-in employer never a candidate ad", () => {
    expect(reason({ audience: "employer" }, { viewer: "candidate" })).toBe("audience"); expect(reason({ audience: "candidate" }, { viewer: "employer" })).toBe("audience");
    expect(reason({ audience: "candidate" }, { viewer: "candidate" })).toBeNull(); expect(reason({ audience: "both" }, { viewer: "employer" })).toBeNull();
    expect(reason({ audience: "employer" }, { viewer: "visitor" })).toBeNull(); expect(reason({ audience: "candidate" }, { viewer: "visitor" })).toBeNull();
  });
  it("frequency cap: not once this visitor has seen it the daily limit", () => {
    const a = ad(); expect(ineligibleReason(a, ctx({ freq: { [a.ad_id]: { n: DEFAULTS.dailyCap - 1, last: NOW } } }))).toBeNull();
    expect(ineligibleReason(a, ctx({ freq: { [a.ad_id]: { n: DEFAULTS.dailyCap, last: NOW } } }))).toBe("frequency-cap");
    expect(ineligibleReason(a, ctx({ freq: { other: { n: 99, last: NOW } } }))).toBeNull();
  });
  it("exclusion: not an ad already used elsewhere on the page", () => {
    const a = ad(); expect(ineligibleReason(a, ctx({ exclude: [a.ad_id] }))).toBe("excluded"); expect(isEligible(a, ctx({ exclude: ["x"] }))).toBe(true);
  });
  it("selectAd returns only an eligible ad, among a list made of every kind of ineligible one", () => {
    const good = ad({ ad_id: "good" });
    const bad = [ad({ status: "draft" }), ad({ status: "paused" }), ad({ ends_at: new Date(NOW - 1).toISOString() }), ad({ starts_at: new Date(NOW + 1e6).toISOString() }), ad({ max_impressions: 5, views: 5 }), ad({ format: "popup" }), ad({ placements: ["help-end"] }), ad({ audience: "employer" })];
    for (let seed = 0; seed < 40; seed++) { const c = ctx({ viewer: "candidate", rng: seededRng(seed) }); expect(selectAd([...bad, good], c)?.ad_id).toBe("good"); expect(selectAd(bad, c)).toBeNull(); }
  });
  it("never returns an ineligible ad: 300 random lists and contexts", () => {
    const r = seededRng(2027);
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
    for (let i = 0; i < 300; i++) {
      const ads = Array.from({ length: 1 + Math.floor(r() * 8) }, () => ad({
        status: pick(["active", "active", "draft", "paused"] as const), audience: pick(["candidate", "employer", "both"] as const), format: pick(["inline", "popup", "both"] as const), topics: pick([[], ["home"], ["employers"], ["home", "trust"]]),
        placements: pick([[], ["home-end"], ["popup"], ["platform-end"]]), priority: Math.floor(r() * 101), views: Math.floor(r() * 500), clicks: Math.floor(r() * 20), max_impressions: pick([null, 100, 400]),
        starts_at: pick([null, new Date(NOW - 1e6).toISOString(), new Date(NOW + 1e6).toISOString()]), ends_at: pick([null, new Date(NOW + 1e6).toISOString(), new Date(NOW - 1e5).toISOString()]) }));
      const c = ctx({ viewer: pick(["candidate", "employer", "visitor"] as const), format: pick(["inline", "popup"] as const), placement: pick(["home-end", "popup", "platform-end"] as const), lean: pick(["candidate", "employer", "neutral"] as const), topic: pick(["home", "employers", null] as const), freq: Object.fromEntries(ads.filter(() => r() < 0.3).map((a) => [a.ad_id, { n: Math.floor(r() * 15), last: NOW }])), rng: seededRng(i) });
      const got = selectAd(ads, c);
      if (got) expect(ineligibleReason(got, c), JSON.stringify(got)).toBeNull(); else expect(eligibleAds(ads, c)).toEqual([]);
    }
  });
  it("an empty list gives nothing", () => { expect(selectAd([], ctx())).toBeNull(); expect(eligibleAds([], ctx())).toEqual([]); });
});

describe("the choice among eligible ads", () => {
  it("is deterministic: the same ads, context and seed give the same ad, whatever the order of the list", () => {
    const ads = Array.from({ length: 6 }, (_, i) => ad({ ad_id: `d-${i}`, priority: 40 + i }));
    for (let seed = 0; seed < 25; seed++) {
      const first = selectAd(ads, ctx({ rng: seededRng(seed) }))!.ad_id;
      expect(selectAd(ads, ctx({ rng: seededRng(seed) }))!.ad_id).toBe(first);
      expect(selectAd([...ads].reverse(), ctx({ rng: seededRng(seed) }))!.ad_id).toBe(first);
    }
  });
  it("prefers the ad whose topic is the page's", () => {
    const home = ad({ ad_id: "home", topics: ["home"] }), emp = ad({ ad_id: "emp", topics: ["employers"] });
    for (let s = 0; s < 20; s++) expect(selectAd([emp, home], ctx({ topic: "home", rng: seededRng(s) }), noExplore)!.ad_id).toBe("home");
    for (let s = 0; s < 20; s++) expect(selectAd([emp, home], ctx({ topic: "employers", rng: seededRng(s) }), noExplore)!.ad_id).toBe("emp");
  });
  it("uses an ad for another topic only when no ad suits the page (an ad for another topic is not chosen while another fits)", () => {
    const emp = ad({ ad_id: "emp", topics: ["employers"], priority: 100 }), general = ad({ ad_id: "gen", topics: [], priority: 0 });
    expect(selectAd([emp, general], ctx({ topic: "home", rng: seededRng(3) }), noExplore)!.ad_id).toBe("gen");
    expect(selectAd([emp], ctx({ topic: "home" }))!.ad_id).toBe("emp");
  });
  it("exploration never reaches an ad that does not suit the page while another does", () => {
    const emp = ad({ ad_id: "emp", topics: ["employers"] }), home = ad({ ad_id: "home", topics: ["home"] });
    const always = { ...DEFAULTS, exploreRate: 1 };
    for (let s = 0; s < 60; s++) expect(selectAd([emp, home], ctx({ topic: "home", rng: seededRng(s) }), always)!.ad_id).toBe("home");
  });
  it("a signed-in employer is shown employer ads, a signed-in candidate candidate ads, a visitor on an employer page leans to employer ads but may see the others", () => {
    const ads = [ad({ ad_id: "c", audience: "candidate" }), ad({ ad_id: "e", audience: "employer" })];
    for (let s = 0; s < 30; s++) {
      expect(selectAd(ads, ctx({ viewer: "employer", rng: seededRng(s) }))!.ad_id).toBe("e");
      expect(selectAd(ads, ctx({ viewer: "candidate", rng: seededRng(s) }))!.ad_id).toBe("c");
      expect(selectAd(ads, ctx({ viewer: "visitor", lean: "employer", rng: seededRng(s) }), noExplore)!.ad_id).toBe("e");
      expect(selectAd(ads, ctx({ viewer: "visitor", lean: "candidate", rng: seededRng(s) }), noExplore)!.ad_id).toBe("c");
    }
    const seen = new Set<string>(); for (let s = 0; s < 400; s++) seen.add(selectAd(ads, ctx({ viewer: "visitor", lean: "employer", rng: seededRng(s) }))!.ad_id);
    expect([...seen].sort()).toEqual(["c", "e"]);   // exploration lets the other side show now and then
  });
  it("a neutral page gives a visitor both sides a fair turn", () => {
    const ads = [ad({ ad_id: "c", audience: "candidate" }), ad({ ad_id: "e", audience: "employer" })];
    expect(audienceMatch(ads[0], { viewer: "visitor", lean: "neutral" })).toBe(audienceMatch(ads[1], { viewer: "visitor", lean: "neutral" }));
  });
  it("a higher priority wins when all else is equal", () => {
    const lo = ad({ ad_id: "lo", priority: 10 }), hi = ad({ ad_id: "hi", priority: 90 });
    for (let s = 0; s < 30; s++) expect(selectAd([lo, hi], ctx({ rng: seededRng(s) }), noExplore)!.ad_id).toBe("hi");
  });
  it("a better click-through rate wins when all else is equal, once there is enough history", () => {
    const poor = ad({ ad_id: "poor", views: 5000, clicks: 10 }), good = ad({ ad_id: "good", views: 5000, clicks: 400 });
    for (let s = 0; s < 30; s++) expect(selectAd([poor, good], ctx({ rng: seededRng(s) }), noExplore)!.ad_id).toBe("good");
  });
  it("a new ad with no history is not buried by an old one with a modest rate (the prior gives it a fair start)", () => {
    const old = ad({ ad_id: "old", views: 20000, clicks: 500 }), fresh = ad({ ad_id: "fresh", views: 0, clicks: 0 });
    expect(smoothedCtr(0, 0)).toBeCloseTo(DEFAULTS.priorCtr, 10);
    const gap = fitness(old, ctx({ rng: () => 0 })) - fitness(fresh, ctx({ rng: () => 0 }));
    expect(Math.abs(gap)).toBeLessThan(0.5);                          // within a fraction of one priority step
    let freshWins = 0; for (let s = 0; s < 200; s++) if (selectAd([old, fresh], ctx({ rng: seededRng(s) }))!.ad_id === "fresh") freshWins++;
    expect(freshWins).toBeGreaterThan(20);
  });
  it("exploration: about one choice in ten is made at random among the relevant ads, so a weak ad still shows now and then", () => {
    const strong = ad({ ad_id: "strong", priority: 100 }), weak = ad({ ad_id: "weak", priority: 0 });
    let weakShown = 0; const N = 2000;
    for (let s = 0; s < N; s++) if (selectAd([strong, weak], ctx({ rng: seededRng(s) }))!.ad_id === "weak") weakShown++;
    expect(weakShown / N).toBeGreaterThan(0.03); expect(weakShown / N).toBeLessThan(0.09);       // half of the 10 percent
    let none = 0; for (let s = 0; s < 300; s++) if (selectAd([strong, weak], ctx({ rng: seededRng(s) }), noExplore)!.ad_id === "weak") none++;
    expect(none).toBe(0);
  });
  it("rotation: the ad just shown steps back, so two equal ads take turns", () => {
    const a = ad({ ad_id: "a" }), b = ad({ ad_id: "b" });
    for (let s = 0; s < 30; s++) {
      expect(selectAd([a, b], ctx({ recent: ["a"], rng: seededRng(s) }), noExplore)!.ad_id).toBe("b");
      expect(selectAd([a, b], ctx({ recent: ["b"], rng: seededRng(s) }), noExplore)!.ad_id).toBe("a");
    }
    // simulate a run of page views: both appear, never the same one three times running
    const recent: string[] = []; const shown: string[] = [];
    for (let i = 0; i < 20; i++) { const pick = selectAd([a, b], ctx({ recent: [...recent], rng: seededRng(100 + i) }), noExplore)!.ad_id; shown.push(pick); recent.push(pick); }
    expect(new Set(shown).size).toBe(2); expect(shown.join("")).not.toMatch(/aaa|bbb/);
  });
  it("rotation does not hide an ad that is far better: a much higher priority still returns", () => {
    const a = ad({ ad_id: "a", priority: 100, views: 3000, clicks: 300 }), b = ad({ ad_id: "b", priority: 0 });
    expect(selectAd([a, b], ctx({ recent: ["a"], rng: seededRng(5) }), noExplore)!.ad_id).toBe("a");
  });
  it("frequency: an ad this visitor has seen often today steps back, and is gone at the cap", () => {
    const seen = ad({ ad_id: "seen" }), fresh = ad({ ad_id: "fresh" });
    for (let s = 0; s < 20; s++) expect(selectAd([seen, fresh], ctx({ freq: { seen: { n: 8, last: NOW - 1e6 } }, rng: seededRng(s) }), noExplore)!.ad_id).toBe("fresh");
    expect(selectAd([seen], ctx({ freq: { seen: { n: DEFAULTS.dailyCap, last: NOW } } }))).toBeNull();
  });
  it("a single eligible ad is returned (nothing to rotate to)", () => {
    const only = ad({ ad_id: "only" }); expect(selectAd([only], ctx({ recent: ["only"] }))!.ad_id).toBe("only");
  });
});

describe("the parts of the fitness", () => {
  it("click-through rate is smoothed towards the prior and approaches the real rate with history", () => {
    expect(smoothedCtr(0, 0, 0.02, 100)).toBeCloseTo(0.02); expect(smoothedCtr(5, 10, 0.02, 100)).toBeCloseTo((5 + 2) / 110);
    expect(smoothedCtr(100, 1000, 0.02, 100)).toBeCloseTo(102 / 1100); expect(smoothedCtr(50000, 1_000_000, 0.02, 100)).toBeCloseTo(0.05, 3);
    expect(smoothedCtr(5, 3)).toBeLessThanOrEqual(1); expect(smoothedCtr(-4, -4)).toBeGreaterThan(0);
  });
  it("topic match: 1 for the page's topic, 0.4 for an ad with no topic, 0 for other topics, 0.5 when the page has none", () => {
    expect(topicMatch(ad({ topics: ["home"] }), "home")).toBe(1); expect(topicMatch(ad({ topics: [] }), "home")).toBe(0.4); expect(topicMatch(ad({ topics: ["trust"] }), "home")).toBe(0); expect(topicMatch(ad({ topics: ["trust"] }), null)).toBe(0.5);
  });
  it("audience match for signed-in people and for a visitor on a leaning page", () => {
    const m = (audience: AdRecord["audience"], viewer: Context["viewer"], lean: Context["lean"] = "neutral") => audienceMatch(ad({ audience }), { viewer, lean });
    expect([m("employer", "employer"), m("both", "employer"), m("candidate", "employer")]).toEqual([1, 0.6, 0]);
    expect([m("employer", "visitor", "employer"), m("both", "visitor", "employer"), m("candidate", "visitor", "employer")]).toEqual([1, 0.7, 0.2]);
    expect([m("both", "visitor"), m("employer", "visitor")]).toEqual([1, 0.7]);
  });
  it("the fitness rises with priority, topic fit and rate, and falls with frequency and recency", () => {
    const base = ad({ ad_id: "x" }); const c = ctx({ rng: () => 0 });
    const f = (a: AdRecord, cc: Context = c) => fitness(a, cc);
    expect(f({ ...base, priority: 80 })).toBeGreaterThan(f({ ...base, priority: 20 })); expect(f({ ...base, topics: ["home"] })).toBeGreaterThan(f({ ...base, topics: ["trust"] }));
    expect(f({ ...base, views: 1000, clicks: 100 })).toBeGreaterThan(f({ ...base, views: 1000, clicks: 5 }));
    expect(f(base, { ...c, freq: { x: { n: 6, last: NOW } } })).toBeLessThan(f(base)); expect(f(base, { ...c, recent: ["x"] })).toBeLessThan(f(base));
    expect(f(base, { ...c, recent: ["x", "y"] })).toBeGreaterThan(f(base, { ...c, recent: ["y", "x"] }));
  });
});

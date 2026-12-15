/**
 * Internal ads, the rest of the pure library: which page has which topic and space, which links and wording are allowed, the administrator's form, the counts, and what a visitor's own device
 * remembers (including when its storage refuses to work).
 */
import { describe, expect, it } from "vitest";
import { PLACEMENTS, SLOTS, TOPICS, pageLean, pageTopic, popupAllowedOnPath, slotForPath } from "@/lib/ads/topics";
import { adWordingOk, isInternalAdLink, isSafeAdImage, isSafeAdLink } from "@/lib/ads/link";
import { adProblems, ctrOf, emptyForm, explain, fromRow, localInput, percent, standing, toPayload, totalsByAd, type AdForm } from "@/lib/ads/form";
import { LIST_TTL_MS, bumpFreq, dayOf, makeStore, markPopupShown, popupShown, pushRecent, readFreq, readList, readRecent, writeList } from "@/lib/ads/frequency";
import { toAd } from "@/lib/ads/service";

describe("which page has which topic, side and space", () => {
  const rows: [string, string | null, string, string | null, boolean][] = [
    ["/", "home", "neutral", "home-end", true], ["/platform", "platform", "candidate", "platform-end", true], ["/employers", "employers", "employer", "employers-end", true],
    ["/schools", "schools", "neutral", "schools-end", true], ["/about", "trust", "neutral", "about-end", true], ["/careers", "careers", "candidate", "careers-end", true],
    ["/press", "trust", "neutral", "press-end", true], ["/blog", "learning", "neutral", "blog-end", true], ["/blog/some-post", "learning", "neutral", "post-end", true],
    ["/help", "support", "neutral", "help-end", true], ["/security", "trust", "neutral", "security-end", true], ["/employers/", "employers", "employer", "employers-end", true],
  ];
  for (const [path, topic, lean, slot, popup] of rows) it(`${path}: ${topic}, leans ${lean}, space ${slot}`, () => {
    expect([pageTopic(path), pageLean(path), slotForPath(path), popupAllowedOnPath(path)]).toEqual([topic, lean, slot, popup]);
  });
  it("carries no ad and allows no pop-up on forms, payment, meetings, guest links, reports, verification, auth and every signed-in screen", () => {
    for (const p of ["/login", "/join", "/join/abc", "/get-started", "/forgot-password", "/auth/callback", "/auth/reset-password", "/contact", "/meetings", "/meet/123", "/board-forum", "/board-members", "/report", "/verify", "/verify/ber/1", "/verify/token/x", "/verify/ABC123", "/print/ber/1",
      "/dashboard/candidate", "/dashboard/employer/reports", "/dashboard/admin/ads", "/dashboard/mentor", "/dashboard/school", "/test-chat", "/privacy", "/terms", "/checkout", "/pricing/pay", "/nope", "/blog/a/b"]) {
      expect([p, slotForPath(p), popupAllowedOnPath(p), pageTopic(p)]).toEqual([p, null, false, null]);
    }
  });
  it("the topics and places are unique, and every place but the pop-up is the space of some page", () => {
    expect(new Set(TOPICS).size).toBe(TOPICS.length); expect(new Set(PLACEMENTS).size).toBe(PLACEMENTS.length);
    const used = new Set(["/", "/platform", "/employers", "/schools", "/about", "/careers", "/press", "/blog", "/blog/x", "/help", "/security"].map(slotForPath));
    expect([...used].sort()).toEqual([...SLOTS].sort());
  });
});

describe("links and wording", () => {
  it("accepts an internal path and an https address", () => {
    for (const v of ["/", "/platform", "/blog/a-post?x=1#top", "https://example.com", "https://www.example.co.uk/a/b?c=d#e", "https://example.com:8443/x", "/a%20b"]) expect(isSafeAdLink(v), v).toBe(true);
  });
  it("refuses anything else: script and data addresses, plain http, protocol-relative and backslash tricks, credentials, hosts without a dot, spaces, markup, parent paths", () => {
    for (const v of ["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "http://example.com/", "//evil.example.com/", "/\\evil.example.com", "https://localhost/", "https://user@example.com/", "https://example.com\\@evil.com",
      "mailto:a@b.co", "tel:+15555550100", "ftp://example.com/", "platform", "", "https://", "/a b", "/<script>", "https://exa mple.com", "/../etc", "https://example.com/\"x", "https://-bad.example.com/"])
      expect(isSafeAdLink(v), JSON.stringify(v)).toBe(false);
    for (const v of [null, undefined, 5, {}, [] as unknown]) expect(isSafeAdLink(v)).toBe(false);
    expect(isSafeAdLink("/" + "a".repeat(499))).toBe(true); expect(isSafeAdLink("/" + "a".repeat(500))).toBe(false);
  });
  it("a picture address follows the same rule, and a link is internal when it starts with a slash", () => {
    expect(isSafeAdImage("/x.png")).toBe(true); expect(isSafeAdImage("javascript:1")).toBe(false); expect(isInternalAdLink("/a")).toBe(true); expect(isInternalAdLink("https://a.co")).toBe(false);
  });
  it("wording: no markup, no retired product names, no non-American spelling of Behavioral", () => {
    for (const v of ["A plain line", "Your Behavioral Evidence Report", "a < b is fine in maths? no"]) if (!/[<>]/.test(v)) expect(adWordingOk(v), v).toBe(true);
    for (const v of ["a <b>bold</b>", "x > y", "your Skill  Passport", "mentor-gated course", "your behaviou" + "ral report", "BEHAVIOU" + "RAL"]) expect(adWordingOk(v), v).toBe(false);
    expect(adWordingOk(5 as unknown)).toBe(false);
  });
});

describe("the administrator's form", () => {
  const good = (): AdForm => ({ ...emptyForm(), headline: "Probation Blueprint", line: "A free course for your first months.", button_label: "Take your free course", link: "/get-started" });
  it("a complete form has no problem; an empty one has one for every required field", () => {
    expect(adProblems(good())).toEqual({}); expect(Object.keys(adProblems(emptyForm())).sort()).toEqual(["button_label", "headline", "line", "link"]);
  });
  it("explains each mistake against the right field", () => {
    const p = (o: Partial<AdForm>) => adProblems({ ...good(), ...o });
    expect(p({ headline: "ab" }).headline).toBeTruthy(); expect(p({ headline: "x".repeat(71) }).headline).toBeTruthy(); expect(p({ line: "x".repeat(141) }).line).toBeTruthy(); expect(p({ button_label: "x".repeat(29) }).button_label).toBeTruthy();
    expect(p({ link: "javascript:alert(1)" }).link).toBeTruthy(); expect(p({ link: "http://example.com" }).link).toBeTruthy();
    expect(p({ image_url: "https://example.com/a.png" }).image_alt).toBeTruthy(); expect(p({ image_url: "https://example.com/a.png", image_alt: "A small picture" })).toEqual({}); expect(p({ image_url: "javascript:1", image_alt: "x" }).image_url).toBeTruthy();
    expect(p({ priority: "101" }).priority).toBeTruthy(); expect(p({ priority: "-1" }).priority).toBeTruthy(); expect(p({ priority: "ten" }).priority).toBeTruthy(); expect(p({ priority: "0" })).toEqual({});
    expect(p({ starts_at: "2027-03-02T10:00", ends_at: "2027-03-02T10:00" }).ends_at).toBeTruthy(); expect(p({ starts_at: "2027-03-02T10:00", ends_at: "2027-03-01T10:00" }).ends_at).toBeTruthy(); expect(p({ starts_at: "2027-03-02T10:00", ends_at: "2027-03-03T10:00" })).toEqual({});
    expect(p({ max_impressions: "0" }).max_impressions).toBeTruthy(); expect(p({ max_clicks: "1.5" }).max_clicks).toBeTruthy(); expect(p({ max_impressions: "1000", max_clicks: "50" })).toEqual({});
    expect(p({ topics: ["cooking"] }).topics).toBeTruthy(); expect(p({ placements: ["checkout"] }).placements).toBeTruthy();
    expect(p({ headline: "A <b>bold</b> one" }).headline).toBeTruthy();
  });
  it("becomes the record the database takes, and back", () => {
    const f: AdForm = { ...good(), image_url: " https://example.com/a.png ", image_alt: " A picture ", audience: "employer", topics: ["home"], placements: ["home-end"], format: "both", priority: "70", status: "active", starts_at: "2027-03-02T10:00", ends_at: "2027-03-09T10:00", max_impressions: "5000", max_clicks: "" };
    const p = toPayload(f) as Record<string, any>;
    expect(p).toMatchObject({ headline: "Probation Blueprint", image_url: "https://example.com/a.png", image_alt: "A picture", audience: "employer", topics: ["home"], placements: ["home-end"], format: "both", priority: 70, status: "active", max_impressions: "5000", max_clicks: null });
    expect(p.ad_id).toBeUndefined(); expect(new Date(p.starts_at).getTime()).toBe(new Date("2027-03-02T10:00").getTime());
    expect(toPayload({ ...good(), ad_id: "abc" }).ad_id).toBe("abc"); expect(toPayload(good())).toMatchObject({ image_url: null, image_alt: null, starts_at: null, ends_at: null });
    const back = fromRow({ ad_id: "x", headline: "H headline", line: "A line", button_label: "Go", link: "/a", image_url: null, image_alt: null, audience: "both", topics: ["home"], placements: [], format: "inline", priority: 50, status: "paused", starts_at: new Date("2027-03-02T10:00").toISOString(), ends_at: null, max_impressions: 100, max_clicks: null });
    expect(back).toMatchObject({ ad_id: "x", priority: "50", status: "paused", starts_at: "2027-03-02T10:00", ends_at: "", max_impressions: "100", max_clicks: "" });
    expect(localInput(null)).toBe(""); expect(localInput("not a date")).toBe("");
  });
  it("totals the counts per ad, place and day, and works out the click-through rate", () => {
    const t = totalsByAd([
      { ad_id: "a", day: "2027-03-01", placement: "home-end", impressions: 10, clicks: 1 }, { ad_id: "a", day: "2027-03-02", placement: "home-end", impressions: "30", clicks: "3" }, { ad_id: "a", day: "2027-03-02", placement: "popup", impressions: 10, clicks: 0 }, { ad_id: "b", day: "2027-03-02", placement: "home-end", impressions: 0, clicks: 0 }]);
    expect(t.get("a")).toMatchObject({ views: 50, clicks: 4, ctr: 0.08, byPlacement: { "home-end": { views: 40, clicks: 4 }, popup: { views: 10, clicks: 0 } }, byDay: { "2027-03-01": { views: 10, clicks: 1 }, "2027-03-02": { views: 40, clicks: 3 } } });
    expect(t.get("b")!.ctr).toBeNull(); expect(ctrOf(0, 0)).toBeNull(); expect(ctrOf(200, 5)).toBe(0.025); expect(percent(0.025)).toBe("2.50%"); expect(percent(0.25)).toBe("25.0%"); expect(percent(null)).toBe("no views yet");
  });
  it("says where an ad stands today", () => {
    const now = Date.parse("2027-03-10T12:00:00Z"), d = (ms: number) => new Date(now + ms).toISOString();
    const s = (o: object, views = 0) => standing({ status: "active", starts_at: null, ends_at: null, max_impressions: null, ...o } as any, views, now);
    expect([s({ status: "draft" }), s({ status: "paused" }), s({ starts_at: d(1) }), s({ ends_at: d(0) }), s({ max_impressions: 10 }, 10), s({ max_impressions: 10 }, 9), s({})]).toEqual(["draft", "paused", "scheduled", "ended", "over its cap", "live", "live"]);
  });
  it("explains the database's refusals in plain words", () => {
    expect(explain("new row violates check constraint \"ads_link_check\"")).toMatch(/link/i); expect(explain("ADS_ADMIN_ONLY")).toMatch(/administrator/); expect(explain("ADS_NOT_FOUND")).toMatch(/no longer/); expect(explain("something else")).toBe("something else");
    expect(explain("ads_image_needs_alt_check")).toMatch(/description/); expect(explain("ads_dates_check")).toMatch(/end/);
  });
});

describe("what the visitor's device remembers", () => {
  const NOW = Date.parse("2027-03-10T12:00:00Z");
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m } as unknown as Storage & { m: Map<string, string> }; };
  const fresh = () => { const b = mem(); return makeStore(() => b); };
  const broken = (): Storage => ({ getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } }) as unknown as Storage;

  it("counts how often an ad was seen today, and starts again on a new day", () => {
    const s = fresh();
    expect(readFreq(s, NOW)).toEqual({}); bumpFreq(s, "a", NOW); bumpFreq(s, "a", NOW + 5); bumpFreq(s, "b", NOW + 9);
    expect(readFreq(s, NOW + 10)).toEqual({ a: { n: 2, last: NOW + 5 }, b: { n: 1, last: NOW + 9 } });
    expect(readFreq(s, NOW + 86400e3)).toEqual({}); expect(dayOf(NOW)).toBe("2027-03-10");
  });
  it("survives storage that throws on every read and write: the count is kept for the page, nothing breaks", () => {
    const s = makeStore(() => broken());
    expect(() => bumpFreq(s, "a", NOW)).not.toThrow(); expect(readFreq(s, NOW)).toEqual({ a: { n: 1, last: NOW } });
    expect(() => pushRecent(s, "a")).not.toThrow(); expect(readRecent(s)).toEqual(["a"]);
    markPopupShown(s); expect(popupShown(s)).toBe(true); expect(() => s.remove("x")).not.toThrow();
  });
  it("survives there being no storage at all (the accessor itself throws or gives nothing)", () => {
    for (const backing of [() => null, () => undefined, () => { throw new Error("SecurityError"); }]) {
      const s = makeStore(backing as () => Storage | null);
      bumpFreq(s, "a", NOW); expect(readFreq(s, NOW).a.n).toBe(1); markPopupShown(s); expect(popupShown(s)).toBe(true);
    }
  });
  it("uses the browser's storage when it works, and keeps nothing it cannot read", () => {
    const b = mem(); const s = makeStore(() => b); bumpFreq(s, "a", NOW); expect([...b.m.keys()]).toEqual(["t3a.ads.freq.v1"]);
    expect(readFreq(makeStore(() => b), NOW).a.n).toBe(1);
    for (const junk of ["not json", "null", "[]", JSON.stringify({ day: dayOf(NOW), ads: "x" }), JSON.stringify({ day: dayOf(NOW), ads: { a: { n: "many", last: 1 } } }), JSON.stringify({ day: dayOf(NOW), ads: { a: { n: -3, last: 1 } } })]) {
      b.m.set("t3a.ads.freq.v1", junk); expect(readFreq(makeStore(() => b), NOW), junk).toEqual({});
    }
  });
  it("remembers the ads shown lately, newest last, at most six, without repeats", () => {
    const s = fresh(); for (const id of ["a", "b", "c", "a", "d", "e", "f", "g"]) pushRecent(s, id);
    expect(readRecent(s)).toEqual(["c", "a", "d", "e", "f", "g"]);
  });
  it("reads back at most the last six, even from a longer list", () => {
    const s = fresh(); s.set("t3a.ads.recent.v1", JSON.stringify(["1", "2", "3", "4", "5", "6", "7", "8", 9, null])); expect(readRecent(s)).toEqual(["3", "4", "5", "6", "7", "8"]);
  });
  it("remembers that the pop-up has opened this visit", () => {
    const s = fresh(); expect(popupShown(s)).toBe(false); markPopupShown(s); expect(popupShown(s)).toBe(true);
  });
  it("keeps the ad list for a minute and not longer", () => {
    const s = fresh(); expect(readList(s, NOW)).toBeNull(); writeList(s, NOW, []);
    expect(readList(s, NOW + LIST_TTL_MS - 1)).toEqual([]); expect(readList(s, NOW + LIST_TTL_MS + 1)).toBeNull(); expect(readList(s, NOW - 1)).toBeNull();
    s.set("t3a.ads.list.v1", "garbage"); expect(readList(s, NOW)).toBeNull();
  });
});

describe("a row from the database becomes an ad only if a page may show it", () => {
  const row = (o: Record<string, unknown> = {}) => ({ ad_id: "x", headline: "H headline", line: "A line", button_label: "Go", link: "/platform", image_url: null, image_alt: null, audience: "both", topics: ["home", "bogus"], placements: ["home-end", "bogus"], format: "inline", priority: 50, status: "active", starts_at: null, ends_at: null, max_impressions: null, views: "12", clicks: 3, ...o });
  it("reads a good row, drops unknown topics and places, and reads counts that arrive as text", () => {
    expect(toAd(row())).toMatchObject({ ad_id: "x", topics: ["home"], placements: ["home-end"], views: 12, clicks: 3, max_impressions: null, image_url: null });
    expect(toAd(row({ max_impressions: "500", image_url: "https://example.com/a.png", image_alt: "A picture" }))).toMatchObject({ max_impressions: 500, image_url: "https://example.com/a.png" });
  });
  it("drops a row with an unsafe link or picture, a picture without a description, or anything of the wrong shape", () => {
    for (const bad of [row({ link: "javascript:alert(1)" }), row({ link: "http://example.com" }), row({ link: 5 }), row({ image_url: "javascript:1", image_alt: "x" }), row({ image_url: "https://example.com/a.png", image_alt: "" }), row({ image_url: "https://example.com/a.png" }),
      row({ audience: "everyone" }), row({ format: "banner" }), row({ status: "archived" }), row({ priority: "high" }), row({ headline: 5 }), null, "text", 5, undefined]) expect(toAd(bad), JSON.stringify(bad)).toBeNull();
  });
});

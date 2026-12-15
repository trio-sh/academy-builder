/** The ads' link to the database: a failure shows no ad and never throws; the list is fetched once a minute; a count that cannot be sent is lost quietly. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
import { countAd, forgetAds, loadAds } from "@/lib/ads/service";
import { makeStore } from "@/lib/ads/frequency";

const fresh = () => { const m = new Map<string, string>(); return makeStore(() => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }) as unknown as Storage); };
const row = (o: Record<string, unknown> = {}) => ({ ad_id: "x", headline: "A headline", line: "A line", button_label: "Go", link: "/platform", image_url: null, image_alt: null, audience: "both", topics: [], placements: [], format: "inline", priority: 50, status: "active", starts_at: null, ends_at: null, max_impressions: null, views: 0, clicks: 0, ...o });

beforeEach(() => { rpc.mockReset(); forgetAds(fresh()); });

describe("loading the ads", () => {
  it("returns the live ads, and drops a row whose link is not safe whatever the database said", async () => {
    rpc.mockResolvedValue({ data: [row({ ad_id: "a" }), row({ ad_id: "b", link: "javascript:alert(1)" }), row({ ad_id: "c", link: "https://example.com/" })], error: null });
    const ads = await loadAds(() => 1000, fresh());
    expect(ads.map((a) => a.ad_id)).toEqual(["a", "c"]); expect(rpc).toHaveBeenCalledWith("ads_public", {});
  });
  it("an error from the database gives no ads and does not throw", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } }); expect(await loadAds(() => 1000, fresh())).toEqual([]);
  });
  it("a request that rejects or throws gives no ads and does not throw", async () => {
    rpc.mockRejectedValue(new Error("network down")); expect(await loadAds(() => 1000, fresh())).toEqual([]);
    forgetAds(fresh()); rpc.mockImplementation(() => { throw new Error("sync failure"); }); expect(await loadAds(() => 1000, fresh())).toEqual([]);
  });
  it("a rejected request is remembered for fifteen seconds too, and then tried again", async () => {
    rpc.mockRejectedValue(new Error("network down")); const s = fresh();
    await loadAds(() => 1000, s); await loadAds(() => 9000, s); expect(rpc).toHaveBeenCalledTimes(1);
    rpc.mockResolvedValue({ data: [row()], error: null }); expect((await loadAds(() => 17_000, s)).length).toBe(1); expect(rpc).toHaveBeenCalledTimes(2);
  });
  it("an answer that is not a list gives no ads", async () => { rpc.mockResolvedValue({ data: { not: "a list" }, error: null }); expect(await loadAds(() => 1000, fresh())).toEqual([]); });
  it("fetches once for a minute, then again", async () => {
    rpc.mockResolvedValue({ data: [row()], error: null }); const s = fresh();
    await loadAds(() => 1000, s); await loadAds(() => 30_000, s); await loadAds(() => 59_000, s); expect(rpc).toHaveBeenCalledTimes(1);
    await loadAds(() => 62_000, s); expect(rpc).toHaveBeenCalledTimes(2);
  });
  it("two pages asking at the same moment share one request", async () => {
    let done!: (v: unknown) => void; rpc.mockReturnValue(new Promise((r) => { done = r; })); const s = fresh();
    const a = loadAds(() => 1000, s), b = loadAds(() => 1000, s); done({ data: [row()], error: null });
    expect((await a).length).toBe(1); expect((await b).length).toBe(1); expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("a failure is remembered for fifteen seconds only, so the service is tried again soon", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } }); const s = fresh();
    await loadAds(() => 1000, s); await loadAds(() => 10_000, s); expect(rpc).toHaveBeenCalledTimes(1);
    rpc.mockResolvedValue({ data: [row()], error: null }); expect((await loadAds(() => 17_000, s)).length).toBe(1); expect(rpc).toHaveBeenCalledTimes(2);
  });
  it("works when the visit's storage is broken", async () => {
    rpc.mockResolvedValue({ data: [row()], error: null });
    const broken = makeStore(() => ({ getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); } }) as unknown as Storage);
    expect((await loadAds(() => 1000, broken)).length).toBe(1);
  });
});

describe("counting", () => {
  it("sends one view or click for an ad and a place", () => {
    rpc.mockResolvedValue({ data: "counted", error: null }); countAd("a1", "impression", "home-end"); countAd("a1", "click", "popup");
    expect(rpc.mock.calls).toEqual([["ad_count", { p_ad: "a1", p_kind: "impression", p_placement: "home-end" }], ["ad_count", { p_ad: "a1", p_kind: "click", p_placement: "popup" }]]);
  });
  it("loses a count quietly when it cannot be sent", async () => {
    rpc.mockRejectedValue(new Error("offline")); expect(() => countAd("a1", "click", "popup")).not.toThrow();
    rpc.mockImplementation(() => { throw new Error("sync"); }); expect(() => countAd("a1", "click", "popup")).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });
});

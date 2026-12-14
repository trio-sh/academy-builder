import { describe, it, expect } from "vitest";
import { GUEST_MESSAGES, GuestError, forgetGuest, guestJoin, guestLinkUrl, guestRejoin, loadGuest, refreshInMs, saveGuest, tokenFromHash } from "@/lib/meeting/guest";

const ID = "3f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f01", TOKEN = "ab12".repeat(16), SECRET = "cd34".repeat(16);
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };

describe("the guest link", () => {
  it("is /join/<meeting>#k=<secret>, with the secret only after the #", () => {
    const u = guestLinkUrl("https://the3rdacademy.com/", ID, TOKEN); expect(u).toBe(`https://the3rdacademy.com/join/${ID}#k=${TOKEN}`);
    expect(new URL(u).search).toBe(""); expect(new URL(u).pathname).not.toContain(TOKEN);                  // the part after # is never sent to a server
  });
  it("reads the secret back from the fragment, and nothing that is not a 64 character hex secret", () => {
    expect(tokenFromHash(`#k=${TOKEN}`)).toBe(TOKEN); expect(tokenFromHash(`k=${TOKEN}`)).toBe(TOKEN); expect(tokenFromHash(`#a=1&k=${TOKEN}&b=2`)).toBe(TOKEN); expect(tokenFromHash(`#k=${TOKEN.toUpperCase()}`)).toBe(TOKEN);
    for (const bad of ["", "#", "#k=", "#k=short", `#k=${TOKEN}0`, `#k=${"g".repeat(64)}`, `#key=${TOKEN}`, `#k=${TOKEN.slice(0, 63)}`]) expect(tokenFromHash(bad), bad).toBeNull();
  });
});

describe("remembering a guest in this browser", () => {
  it("keeps the id, secret and name for one meeting only, and forgets on request", () => {
    const s = memory(); saveGuest(ID, { guest_id: ID, secret: SECRET, name: "Gail" }, s);
    expect(loadGuest(ID, s)).toEqual({ guest_id: ID, secret: SECRET, name: "Gail" }); expect(loadGuest("4f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f01", s)).toBeNull();
    forgetGuest(ID, s); expect(loadGuest(ID, s)).toBeNull();
  });
  it("never trusts what it finds there: junk, wrong shapes, a storage that fails, no storage", () => {
    const s = memory(); for (const v of ["not json", "null", "{}", JSON.stringify({ guest_id: "x", secret: SECRET, name: "G" }), JSON.stringify({ guest_id: ID, secret: "short", name: "G" }), JSON.stringify({ guest_id: ID, secret: SECRET, name: 5 })]) { s.m.set(`t3a-guest:${ID}`, v); expect(loadGuest(ID, s), v).toBeNull(); }
    const boom = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(loadGuest(ID, boom)).toBeNull(); expect(() => saveGuest(ID, { guest_id: ID, secret: SECRET, name: "G" }, boom)).not.toThrow(); expect(() => forgetGuest(ID, boom)).not.toThrow();
    expect(loadGuest(ID, null)).toBeNull(); expect(() => saveGuest(ID, { guest_id: ID, secret: SECRET, name: "G" }, null)).not.toThrow();
    s.m.set(`t3a-guest:${ID}`, JSON.stringify({ guest_id: ID, secret: SECRET, name: "x".repeat(200) })); expect(loadGuest(ID, s)!.name.length).toBe(60);
  });
});

describe("asking the server", () => {
  const env = { url: "https://p.supabase.co", key: "anon" };
  it("sends the right request and returns the pass", async () => {
    let seen: any; const post = async (url: string, init: RequestInit) => { seen = { url, init }; return { status: 200, json: async () => ({ guest_id: ID, status: "waiting", title: "T", name: "Gail", access_token: "pass", expires_at: 9, secret: SECRET }) }; };
    const p = await guestJoin(ID, TOKEN, "Gail", post, env); expect(p.access_token).toBe("pass"); expect(seen.url).toBe("https://p.supabase.co/functions/v1/meeting-guest"); expect((seen.init.headers as any).apikey).toBe("anon");
    expect(JSON.parse(seen.init.body as string)).toEqual({ action: "join", meeting_id: ID, token: TOKEN, name: "Gail" });
    await guestRejoin(ID, { guest_id: ID, secret: SECRET, name: "Gail" }, post, env); expect(JSON.parse(seen.init.body as string)).toEqual({ action: "rejoin", meeting_id: ID, guest_id: ID, secret: SECRET });
  });
  it("turns every answer that is not a pass into words for the guest, and never shows server detail", async () => {
    for (const code of Object.keys(GUEST_MESSAGES)) {
      const e = await guestJoin(ID, TOKEN, "G", async () => ({ status: 409, json: async () => ({ error: code, detail: "db secret" }) }), env).catch((x) => x); expect(e).toBeInstanceOf(GuestError); expect(e.code).toBe(code); expect(e.message).toBe(GUEST_MESSAGES[code]); expect(e.message).not.toContain("secret");
    }
    for (const post of [async () => ({ status: 500, json: async () => { throw new Error("x"); } }), async () => { throw new Error("offline"); }, async () => ({ status: 200, json: async () => ({}) }), async () => ({ status: 409, json: async () => ({ error: "weird" }) })]) {
      const e = await guestJoin(ID, TOKEN, "G", post as never, env).catch((x) => x); expect(e).toBeInstanceOf(GuestError); expect(e.message).toBe(GUEST_MESSAGES.unavailable);
    }
  });
  it("every message is a full sentence that tells the guest what to do or what happened", () => { for (const m of Object.values(GUEST_MESSAGES)) expect(m).toMatch(/\.$/); expect(GUEST_MESSAGES.link_invalid).toMatch(/new one/); });
});

describe("refreshing the pass", () => {
  it("asks ten minutes before it runs out, and never sooner than a minute from now", () => {
    const now = 1_000_000; expect(refreshInMs(now / 1000 + 3 * 3600, now)).toBe(3 * 3600 * 1000 - 600_000); expect(refreshInMs(now / 1000 + 120, now)).toBe(60_000); expect(refreshInMs(now / 1000 - 5, now)).toBe(60_000);
  });
});

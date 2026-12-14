/**
 * The relay-credential function: only a signed-in member of an open meeting gets relay servers; the secret is never in a response; every failure says why without leaking anything.
 */
import { describe, it, expect, vi } from "vitest";
import { handle, TTL_SECONDS, type Deps } from "../../supabase/functions/meeting-ice/handler";

const ID = "3f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f01";
const SERVERS = [{ urls: ["stun:stun.example:3478"] }, { urls: ["turn:turn.example:3478"], username: "u", credential: "c" }];
const deps = (o: Partial<Deps> = {}): Deps => ({ getUser: async () => ({ id: "u1" }), canJoin: async () => true, mint: async () => ({ ok: true, iceServers: SERVERS }), ...o });
const req = (o: { method?: string; auth?: string | null; body?: unknown } = {}) => new Request("https://x.test/meeting-ice", {
  method: o.method ?? "POST", headers: { "Content-Type": "application/json", ...(o.auth === null ? {} : { Authorization: o.auth ?? "Bearer token" }) },
  body: (o.method ?? "POST") === "POST" ? JSON.stringify(o.body === undefined ? { meeting_id: ID } : o.body) : undefined,
});
const read = async (r: Response) => ({ status: r.status, body: await r.json().catch(() => null) });

describe("meeting-ice", () => {
  it("gives a member of an open meeting the relay servers and how long they last", async () => {
    const { status, body } = await read(await handle(req(), deps()));
    expect(status).toBe(200); expect(body.iceServers).toEqual(SERVERS); expect(body.ttl).toBe(TTL_SECONDS);
  });
  it("is never cached", async () => { expect((await handle(req(), deps())).headers.get("Cache-Control")).toBe("no-store"); });
  it("asks the database, as the caller, about that exact meeting", async () => {
    const canJoin = vi.fn(async () => true);
    await handle(req({ auth: "Bearer abc" }), deps({ canJoin }));
    expect(canJoin).toHaveBeenCalledWith("Bearer abc", ID);
  });
  it("refuses a request with no sign-in, or one the auth service does not know", async () => {
    const mint = vi.fn();
    expect((await read(await handle(req({ auth: null }), deps({ mint })))).status).toBe(401);
    expect((await read(await handle(req({ auth: "Basic abc" }), deps({ mint })))).status).toBe(401);
    expect((await read(await handle(req(), deps({ mint, getUser: async () => null })))).status).toBe(401);
    expect((await read(await handle(req(), deps({ mint, getUser: async () => { throw new Error("down"); } })))).status).toBe(401);
    expect(mint).not.toHaveBeenCalled();
  });
  it("refuses someone who is not a member of an open meeting, and never reaches the relay service for them", async () => {
    const mint = vi.fn();
    const r = await read(await handle(req(), deps({ mint, canJoin: async () => false })));
    expect(r.status).toBe(403); expect(r.body.error).toBe("not_a_member_of_an_open_meeting"); expect(mint).not.toHaveBeenCalled();
    expect((await read(await handle(req(), deps({ mint, canJoin: async () => { throw new Error("db down"); } })))).status).toBe(403);
  });
  it("refuses a meeting id that is not a meeting id", async () => {
    const canJoin = vi.fn();
    for (const body of [{}, { meeting_id: 5 }, { meeting_id: "not-a-uuid" }, { meeting_id: ID + "x" }, { meeting_id: `${ID}'; drop table x` }, null, "text"]) {
      expect((await read(await handle(req({ body }), deps({ canJoin })))).status, JSON.stringify(body)).toBe(400);
    }
    expect(canJoin).not.toHaveBeenCalled();
  });
  it("says so when the relay service is not available, and passes on nothing from it", async () => {
    for (const mint of [async () => ({ ok: false }), async () => ({ ok: true }), async () => { throw new Error("boom: secret-token-123"); }]) {
      const res = await read(await handle(req(), deps({ mint })));
      expect(res.status).toBe(502); expect(JSON.stringify(res.body)).not.toContain("secret-token-123");
    }
  });
  it("only answers POST (and the browser's preflight)", async () => {
    expect((await handle(req({ method: "GET" }), deps())).status).toBe(405);
    expect((await handle(req({ method: "OPTIONS" }), deps())).status).toBe(204);
  });
});

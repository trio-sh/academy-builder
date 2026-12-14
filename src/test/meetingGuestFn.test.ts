import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import { handle, hs256, sha256Hex, cleanName, PASS_SECONDS, type Deps } from "../../supabase/functions/meeting-guest/handler";

const ID = "3f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f01", GID = "9a8b7c6d-1b2d-4c3e-8f4a-5b6c7d8e9f02";
const TOKEN = "ab".repeat(32), SECRET = "cd".repeat(32), NOW = new Date("2027-03-01T12:00:00Z");
function mk(o: Partial<Deps> = {}) {
  const calls: any[] = [];
  const deps: Deps = {
    join: async (m, t, n, h) => { calls.push(["join", m, t, n, h]); return { guest_id: GID, status: "waiting", title: "Open house" }; },
    rejoin: async (m, g, h) => { calls.push(["rejoin", m, g, h]); return { guest_id: GID, status: "admitted", title: "Open house", display_name: "Gail" }; },
    sign: async (c) => JSON.stringify(c), randomSecret: () => SECRET, sha256: sha256Hex, now: () => NOW, ...o };
  return { deps, calls };
}
const req = (body: unknown, method = "POST") => new Request("https://x.test/g", { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined });
const out = async (r: Response) => ({ status: r.status, body: await r.json().catch(() => null) });

describe("joining by link", () => {
  it("passes the name and a hash of a fresh secret to the database, never the secret itself, and returns a pass and the secret once", async () => {
    const { deps, calls } = mk(); const r = await out(await handle(req({ action: "join", meeting_id: ID, token: TOKEN, name: "  Gail   Smith " }), deps));
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ guest_id: GID, status: "waiting", title: "Open house", name: "Gail Smith", secret: SECRET });
    expect(calls[0]).toEqual(["join", ID, TOKEN, "Gail Smith", await sha256Hex(SECRET)]); expect(JSON.stringify(calls)).not.toContain(SECRET);
    const claims = JSON.parse(r.body.access_token); expect(claims).toMatchObject({ iss: "supabase", aud: "authenticated", role: "meeting_guest", sub: GID, meeting_id: ID, is_guest: true });
    expect(claims.exp - claims.iat).toBe(PASS_SECONDS); expect(claims.iat).toBe(Math.floor(NOW.getTime() / 1000)); expect(r.body.expires_at).toBe(claims.exp);
  });
  it("the pass has the guest role and no other: never an administrator's or the service's", async () => {
    const { deps } = mk(); const r = await out(await handle(req({ action: "join", meeting_id: ID, token: TOKEN, name: "G" }), deps)); const c = JSON.parse(r.body.access_token);
    expect(c.role).toBe("meeting_guest"); expect(c.role).not.toMatch(/service|admin|authenticated$/); expect(c.sub).toBe(GID);
  });
  it("checks the input before asking the database: a bad meeting, link or name, a body that is too big or not JSON, and any other action", async () => {
    const { deps, calls } = mk();
    for (const b of [{ action: "join", meeting_id: "nope", token: TOKEN, name: "G" }, { action: "join", meeting_id: ID, token: "short", name: "G" }, { action: "join", meeting_id: ID, token: "z".repeat(64), name: "G" }, { action: "join", meeting_id: ID, token: TOKEN },
      { action: "join", meeting_id: ID, token: TOKEN, name: "   " }, { action: "join", meeting_id: ID, token: TOKEN, name: "x".repeat(61) }, { action: "join", meeting_id: ID, token: TOKEN, name: 5 }, { action: "other", meeting_id: ID }, { meeting_id: ID }, [], null])
      expect([400, 403]).toContain((await handle(req(b), deps)).status);
    expect((await handle(req("not json"), deps)).status).toBe(400); expect((await handle(req("x".repeat(2001)), deps)).status).toBe(413); expect((await handle(req({}, "GET"), deps)).status).toBe(405); expect((await handle(req({}, "OPTIONS"), deps)).status).toBe(204);
    expect(calls).toEqual([]);
  });
  it("cleans a name of control and invisible characters", () => { expect(cleanName("A\u0007\n B​z")).toBe("A B z"); expect(cleanName(null)).toBe(""); });
  it("turns each refusal into a status and a short code, and says nothing of the database", async () => {
    for (const [code, status, name] of [["MEETING_LINK_INVALID", 403, "link_invalid"], ["MEETING_LOCKED", 409, "locked"], ["MEETING_NOT_STARTED_YET", 409, "not_started"], ["MEETING_FULL", 409, "full"], ["MEETING_GUEST_RATE", 429, "too_many"], ["MEETING_GUEST_NAME_INVALID", 400, "name_invalid"]] as const) {
      const { deps } = mk({ join: async () => { throw new Error(`secret db text ${code}`); } }); const r = await out(await handle(req({ action: "join", meeting_id: ID, token: TOKEN, name: "G" }), deps));
      expect([r.status, r.body]).toEqual([status, { error: name }]);
    }
    const { deps } = mk({ join: async () => { throw new Error("connection to db at 10.0.0.1 failed"); } }); const r = await out(await handle(req({ action: "join", meeting_id: ID, token: TOKEN, name: "G" }), deps));
    expect([r.status, r.body]).toEqual([502, { error: "unavailable" }]);
  });
});

describe("coming back", () => {
  it("with the secret gives a new pass for the same guest; the secret is hashed before the database sees it", async () => {
    const { deps, calls } = mk(); const r = await out(await handle(req({ action: "rejoin", meeting_id: ID, guest_id: GID, secret: SECRET }), deps));
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ guest_id: GID, status: "admitted", name: "Gail" }); expect(r.body.secret).toBeUndefined();
    expect(calls[0]).toEqual(["rejoin", ID, GID, await sha256Hex(SECRET)]); expect(JSON.parse(r.body.access_token).sub).toBe(GID);
  });
  it("refuses a bad id or secret before the database; a removed or ended guest gets the database's refusal", async () => {
    const { deps, calls } = mk(); for (const b of [{ guest_id: "x", secret: SECRET }, { guest_id: GID, secret: "short" }, { guest_id: GID }, {}]) expect((await handle(req({ action: "rejoin", meeting_id: ID, ...b }), deps)).status).toBe(403); expect(calls).toEqual([]);
    for (const [code, status, name] of [["MEETING_ENTRY_REFUSED", 403, "refused"], ["MEETING_NOT_A_MEMBER_OR_ENDED", 410, "ended"], ["MEETING_LINK_INVALID", 403, "link_invalid"]] as const) {
      const r = await out(await handle(req({ action: "rejoin", meeting_id: ID, guest_id: GID, secret: SECRET }), mk({ rejoin: async () => { throw new Error(code); } }).deps)); expect([r.status, r.body]).toEqual([status, { error: name }]);
    }
  });
});

describe("the signed pass", () => {
  it("is a real HS256 token: its signature checks with the secret and not with another", async () => {
    const sign = hs256("project-secret"); const claims = { role: "meeting_guest", sub: GID, exp: 1 }; const t = await sign(claims); const [h, p, s] = t.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" }); expect(JSON.parse(Buffer.from(p, "base64url").toString())).toEqual(claims);
    expect(s).toBe(createHmac("sha256", "project-secret").update(`${h}.${p}`).digest("base64url")); expect(s).not.toBe(createHmac("sha256", "other").update(`${h}.${p}`).digest("base64url"));
  });
  it("hashes the way the database expects (sha-256, hex)", async () => { expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); });
});

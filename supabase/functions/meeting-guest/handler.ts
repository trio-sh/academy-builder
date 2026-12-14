/**
 * Lets an outside guest into a meeting through its link. Open to anyone who holds the link (no account, no sign-in); the database decides whether the link is good, and the answer is a short-lived pass whose role
 * can reach that one meeting and nothing else. The guest also gets a secret, kept in their own browser, to come back as the same person. Nothing here touches the network or Deno directly, so it is tested as plain code.
 */
export interface JoinRow { guest_id: string; status: string; title: string }
export interface RejoinRow { guest_id: string; status: string; title: string; display_name: string }
export interface Deps {
  join: (meetingId: string, token: string, name: string, secretHash: string) => Promise<JoinRow>;       // throws an Error whose message holds the database's MEETING_ code
  rejoin: (meetingId: string, guestId: string, secretHash: string) => Promise<RejoinRow>;
  /** a signed pass for these claims */
  sign: (claims: Record<string, unknown>) => Promise<string>;
  randomSecret: () => string;
  sha256: (text: string) => Promise<string>;
  now: () => Date;
}
export const PASS_SECONDS = 3 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{32,128}$/i;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
/** the database's refusal, as a status and a short code the screen can word */
const REFUSALS: Record<string, [number, string]> = {
  MEETING_LINK_INVALID: [403, "link_invalid"], MEETING_GUEST_NAME_INVALID: [400, "name_invalid"], MEETING_LOCKED: [409, "locked"], MEETING_NOT_STARTED_YET: [409, "not_started"],
  MEETING_FULL: [409, "full"], MEETING_GUEST_RATE: [429, "too_many"], MEETING_ENTRY_REFUSED: [403, "refused"], MEETING_NOT_A_MEMBER_OR_ENDED: [410, "ended"],
};
function refusal(e: unknown): Response {
  const code = /MEETING_[A-Z_]+/.exec(String((e as Error)?.message ?? ""))?.[0] ?? "";
  const [status, name] = REFUSALS[code] ?? [502, "unavailable"];
  return json(status, { error: name });
}
const STRANGE = new RegExp("[\\u0000-\\u001F\\u007F\\u200B-\\u200F\\u2028-\\u202F\\uFEFF]+", "g");
export const cleanName = (v: unknown): string => (typeof v === "string" ? v.replace(STRANGE, " ").replace(/\s+/g, " ").trim() : "");

export async function handle(req: Request, d: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const raw = await req.text().catch(() => ""); if (raw.length > 2000) return json(413, { error: "too_large" });
  let body: Record<string, unknown>; try { body = JSON.parse(raw); } catch { return json(400, { error: "bad_request" }); }
  if (!body || typeof body !== "object") return json(400, { error: "bad_request" });
  const meetingId = typeof body.meeting_id === "string" ? body.meeting_id : "";
  if (!UUID.test(meetingId)) return json(400, { error: "bad_request" });
  const issue = async (guestId: string) => {
    const iat = Math.floor(d.now().getTime() / 1000), exp = iat + PASS_SECONDS;
    const access_token = await d.sign({ iss: "supabase", aud: "authenticated", role: "meeting_guest", sub: guestId, meeting_id: meetingId, is_guest: true, iat, exp });
    return { access_token, expires_at: exp };
  };
  try {
    if (body.action === "join") {
      const token = typeof body.token === "string" ? body.token : ""; const name = cleanName(body.name);
      if (!HEX.test(token)) return json(403, { error: "link_invalid" });
      if (name.length < 1 || name.length > 60) return json(400, { error: "name_invalid" });
      const secret = d.randomSecret();
      const g = await d.join(meetingId, token, name, await d.sha256(secret));
      return json(200, { guest_id: g.guest_id, status: g.status, title: g.title, name, secret, ...(await issue(g.guest_id)) });
    }
    if (body.action === "rejoin") {
      const guestId = typeof body.guest_id === "string" ? body.guest_id : ""; const secret = typeof body.secret === "string" ? body.secret : "";
      if (!UUID.test(guestId) || !HEX.test(secret)) return json(403, { error: "link_invalid" });
      const g = await d.rejoin(meetingId, guestId, await d.sha256(secret));
      return json(200, { guest_id: g.guest_id, status: g.status, title: g.title, name: g.display_name, ...(await issue(g.guest_id)) });
    }
  } catch (e) { return refusal(e); }
  return json(400, { error: "bad_request" });
}

/** HS256 signing with the Web Crypto API (the same in Deno and in tests) */
export function hs256(secret: string) {
  const enc = new TextEncoder(); const b64 = (b: ArrayBuffer | string) => { const bytes = typeof b === "string" ? enc.encode(b) : new Uint8Array(b); let s = ""; for (const x of bytes) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  return async (claims: Record<string, unknown>) => {
    const data = `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(JSON.stringify(claims))}`;
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return `${data}.${b64(await crypto.subtle.sign("HMAC", key, enc.encode(data)))}`;
  };
}
export const sha256Hex = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))).map((b) => b.toString(16).padStart(2, "0")).join("");
export const randomHex = (bytes = 32) => Array.from(crypto.getRandomValues(new Uint8Array(bytes))).map((b) => b.toString(16).padStart(2, "0")).join("");

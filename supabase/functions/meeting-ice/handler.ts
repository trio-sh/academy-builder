/**
 * Hands a signed-in member of an open meeting the relay (TURN) servers their call may need. The relay credentials are minted here, on the server, from a secret that never reaches the browser,
 * and only after the database confirms the caller may be in that meeting right now. Nothing in this file touches the network or Deno directly, so it is tested as plain code.
 */
export interface Deps {
  /** the signed-in user for this request, or null */
  getUser: (authorization: string) => Promise<{ id: string } | null>;
  /** the database's own answer: may this caller be in the call now (a member of an open meeting) */
  canJoin: (authorization: string, meetingId: string) => Promise<boolean>;
  /** asks the relay service for short-lived credentials */
  mint: (ttlSeconds: number) => Promise<{ ok: boolean; iceServers?: unknown }>;
}

export const TTL_SECONDS = 4 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const authorization = req.headers.get("Authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authorization)) return json(401, { error: "sign_in_required" });
  const user = await deps.getUser(authorization).catch(() => null);
  if (!user) return json(401, { error: "sign_in_required" });
  const body = await req.json().catch(() => null) as { meeting_id?: unknown } | null;
  const meetingId = typeof body?.meeting_id === "string" ? body.meeting_id : "";
  if (!UUID.test(meetingId)) return json(400, { error: "meeting_id_invalid" });
  const allowed = await deps.canJoin(authorization, meetingId).catch(() => false);
  if (!allowed) return json(403, { error: "not_a_member_of_an_open_meeting" });
  const minted = await deps.mint(TTL_SECONDS).catch(() => ({ ok: false }));
  if (!minted.ok || !minted.iceServers) return json(502, { error: "relay_unavailable" });
  return json(200, { iceServers: minted.iceServers, ttl: TTL_SECONDS });
}

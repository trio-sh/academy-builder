/**
 * Makes notes (a summary, decisions and action items) from a meeting's transcript. Only the host can ask; the transcript is handed to the AI as material to summarise, never as instructions; what comes back is
 * checked and kept as plain text. Nothing here touches the network or Deno directly, so it is tested as plain code.
 */
import type { Line, PollResult, Presence } from "./notes.ts";
import { MIN_LINES, MIN_SECONDS_BETWEEN, makeNotes } from "./notes.ts";
export { MAX_NOTES_CHARS, MAX_TRANSCRIPT_CHARS, MIN_LINES, MIN_SECONDS_BETWEEN, SYSTEM, buildTranscript, cleanNotes, makeNotes } from "./notes.ts";
export type { Line } from "./notes.ts";
export interface Loaded { host_id: string; title: string; kind: string; status: string; lines: Line[]; last_notes_at: string | null; attendees: string[]; present?: Presence[]; invited?: string[]; polls?: PollResult[]; sections?: unknown; date: string }
export interface Deps {
  getUser: (authorization: string) => Promise<{ id: string } | null>;
  load: (meetingId: string) => Promise<Loaded | null>;
  complete: (messages: { role: "system" | "user"; content: string }[]) => Promise<string>;
  save: (meetingId: string, body: string, by: string) => Promise<void>;
  now: () => Date;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function handle(req: Request, d: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const authorization = req.headers.get("Authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authorization)) return json(401, { error: "sign_in_required" });
  const body = await req.json().catch(() => null) as { meeting_id?: unknown } | null;
  const meetingId = typeof body?.meeting_id === "string" ? body.meeting_id : "";
  if (!UUID.test(meetingId)) return json(400, { error: "meeting_id_invalid" });
  const user = await d.getUser(authorization).catch(() => null);
  if (!user) return json(401, { error: "sign_in_required" });
  const m = await d.load(meetingId).catch(() => null);
  if (!m || m.host_id !== user.id) return json(404, { error: "meeting_not_found" });          // not theirs looks like not there
  if (m.lines.length < MIN_LINES) return json(422, { error: "not_enough_to_summarise" });
  if (m.last_notes_at && d.now().getTime() - new Date(m.last_notes_at).getTime() < MIN_SECONDS_BETWEEN * 1000) return json(429, { error: "too_soon" });
  let notes: string | null;
  try { notes = await makeNotes(d.complete, { title: m.title, kind: m.kind, date: m.date, attendees: m.attendees, present: m.present, invited: m.invited, polls: m.polls, sections: m.sections as never }, m.lines); } catch { return json(502, { error: "notes_unavailable" }); }
  if (!notes) return json(502, { error: "notes_unavailable" });
  try { await d.save(meetingId, notes, user.id); } catch { return json(500, { error: "could_not_save" }); }
  return json(200, { notes });
}

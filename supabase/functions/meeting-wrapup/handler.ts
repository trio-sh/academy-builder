/**
 * After a meeting: make the notes from the transcript, post them to the Board forum (board meetings), and email them to the people who were in the meeting. Run on a schedule by the server (with its own secret),
 * and by the host when they end a meeting (for that meeting only). Each step is safe to repeat: notes are not made twice, the forum post is unique per meeting, the email is sent once. Nothing here touches the
 * network or Deno directly, so it is tested as plain code.
 */
import { MIN_LINES, makeNotes, type Line, type PollResult, type Presence } from "./notes.ts";

export interface Loaded { host_id: string; title: string; kind: string; lines: Line[]; notes: string | null; posted: boolean; emailed: boolean; attendees: string[]; present?: Presence[]; invited?: string[]; polls?: PollResult[]; sections?: unknown; date: string }
export interface Deps {
  /** true for the server's own call (its schedule secret or its service key) */
  isServer: (req: Request) => boolean;
  getUser: (authorization: string) => Promise<{ id: string } | null>;
  claim: (limit: number, meetingId: string | null) => Promise<string[]>;
  load: (meetingId: string) => Promise<Loaded | null>;
  complete: (messages: { role: "system" | "user"; content: string }[]) => Promise<string>;
  saveNotes: (meetingId: string, body: string) => Promise<void>;
  postToForum: (meetingId: string, title: string, body: string) => Promise<void>;       // must treat "already posted" as success
  /** ok is false when the email function itself could not be asked or refused (error says how); that is a failure to retry, never "nobody to email" */
  emailSummary: (meetingId: string) => Promise<{ sent: number; attendees: number; ok: boolean; error?: string }>;
  /** keeps (or, with null, clears) the reason the last step failed, where the host and the administrators can see it */
  note: (meetingId: string, text: string | null) => Promise<void>;
  /** the server's housekeeping for recordings: close ones whose host went away, remove the files of expired ones */
  sweepRecordings: () => Promise<void>;
  finish: (meetingId: string, status: "done" | "skipped" | "failed", posted: boolean, emailed: boolean) => Promise<void>;
}
export interface Outcome { meeting_id: string; status: "done" | "skipped" | "failed"; posted: boolean; emailed: boolean }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info, x-wrapup-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

export const forumBody = (notes: string) => `${notes}\n\n(The attendance list and any poll results are recorded by the system. The rest was made automatically by AI from the meeting transcript: check it before relying on it.)`;

export async function wrapUp(id: string, d: Deps): Promise<Outcome> {
  let posted = false, emailed = false;
  try {
    const m = await d.load(id);
    if (!m) { await d.finish(id, "skipped", false, false); return { meeting_id: id, status: "skipped", posted, emailed }; }
    if (m.lines.length < MIN_LINES && !m.notes) { await d.finish(id, "skipped", false, false); return { meeting_id: id, status: "skipped", posted, emailed }; }
    let notes = m.notes;
    if (!notes) {
      notes = await makeNotes(d.complete, { title: m.title, kind: m.kind, date: m.date, attendees: m.attendees, present: m.present, invited: m.invited, polls: m.polls, sections: m.sections as never }, m.lines);
      if (!notes) throw new Error("no_notes");
      await d.saveNotes(id, notes);
    }
    if (m.kind === "board") { if (!m.posted) await d.postToForum(id, m.title, forumBody(notes)); posted = true; }
    if (!m.emailed) {
      const r = await d.emailSummary(id);
      if (!r.ok) { await d.note(id, r.error ?? "email_failed").catch(() => {}); await d.finish(id, "failed", posted, false); return { meeting_id: id, status: "failed", posted, emailed }; }
      emailed = r.sent > 0;
      if (r.attendees > 0 && r.sent === 0) { await d.note(id, "email_none_sent").catch(() => {}); await d.finish(id, "failed", posted, false); return { meeting_id: id, status: "failed", posted, emailed }; }
      await d.note(id, r.attendees === 0 ? "no_usable_email_addresses" : r.sent < r.attendees ? `emailed_${r.sent}_of_${r.attendees}` : null).catch(() => {});       // nobody had an address to send to, or some could not be reached: said, not hidden
    }
    else emailed = true;
    await d.finish(id, "done", posted, emailed);
    return { meeting_id: id, status: "done", posted, emailed };
  } catch (e) {
    await d.note(id, `step_failed: ${String((e as Error)?.message ?? e).slice(0, 120)}`).catch(() => {});
    await d.finish(id, "failed", posted, emailed).catch(() => {});
    return { meeting_id: id, status: "failed", posted, emailed };
  }
}

export async function handle(req: Request, d: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const body = await req.json().catch(() => ({})) as { meeting_id?: unknown };
  const asked = typeof body?.meeting_id === "string" ? body.meeting_id : null;
  if (asked !== null && !UUID.test(asked)) return json(400, { error: "meeting_id_invalid" });
  if (d.isServer(req)) {
    const ids = await d.claim(asked ? 1 : 5, asked).catch(() => null);
    if (!ids) return json(500, { error: "claim_failed" });
    const results: Outcome[] = []; for (const id of ids) results.push(await wrapUp(id, d));
    if (!asked) await d.sweepRecordings().catch(() => {});                       // the schedule's own run also tidies recordings; one failing never stops the notes
    return json(200, { results });
  }
  // a person: only the host, only for their own meeting
  const authorization = req.headers.get("Authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authorization)) return json(401, { error: "sign_in_required" });
  const user = await d.getUser(authorization).catch(() => null);
  if (!user) return json(401, { error: "sign_in_required" });
  if (!asked) return json(403, { error: "server_only" });
  const m = await d.load(asked).catch(() => null);
  if (!m || m.host_id !== user.id) return json(404, { error: "meeting_not_found" });
  const ids = await d.claim(1, asked).catch(() => null);
  if (!ids) return json(500, { error: "claim_failed" });
  const results: Outcome[] = []; for (const id of ids) results.push(await wrapUp(id, d));
  return json(200, { results });
}

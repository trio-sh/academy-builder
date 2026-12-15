/**
 * Sends the app's emails. This function is NOT a general mail relay: a signed-in person can only ask for the invitation or reminder of a meeting they host, which goes to the people invited to
 * it with words fixed here; the per-person and per-meeting rates are limited; every send is logged. Raw sending (any recipient, any words) exists only for the server itself, by the service key.
 * Nothing in this file touches the network or Deno directly, so it is tested as plain code.
 */
import { renderMeetingMail, renderSummaryMail, type MailMeeting, type Rendered } from "./render.ts";

export interface Guest { id: string; email: string | null; name: string }
export interface LoadedMeeting { host_id: string; host_name: string; status: string; cancelled?: boolean; mail: MailMeeting; guests: Guest[] }
export interface LoadedSummary { host_id: string; title: string; kind: string; notes: string | null; attendees: Guest[] }
export interface Attachment { filename: string; content: string; contentType: string }
export interface Mail { to: string; toName?: string; subject: string; html: string; text?: string; attachments?: Attachment[] }
export interface Deps {
  getUser: (authorization: string) => Promise<{ id: string } | null>;
  isServiceKey: (authorization: string) => boolean;
  /** `only`: just this one meeting (a time change or a cancellation is about one meeting of a series, and a cancelled one is no longer open) */
  loadMeeting: (meetingId: string, only?: boolean) => Promise<LoadedMeeting | null>;
  loadSummary: (meetingId: string) => Promise<LoadedSummary | null>;
  sentSince: (senderId: string, sinceIso: string, meetingId?: string) => Promise<number>;
  log: (e: { sent_by: string | null; kind: string; to_email: string; meeting_id: string | null; status: "sent" | "failed"; error?: string }) => Promise<void>;
  send: (m: Mail) => Promise<void>;
  appUrl: string;
  now: () => Date;
}

export const LIMIT_PER_SENDER_PER_HOUR = 60;
export const LIMIT_PER_MEETING_PER_HOUR = 24;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const RESERVED = /\.(test|invalid|example|localhost)$/i;     // addresses that can never be delivered (the test accounts)
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function handle(req: Request, d: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const authorization = req.headers.get("Authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authorization)) return json(401, { error: "sign_in_required" });
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return json(400, { error: "bad_request" });

  // the server itself: any recipient, any words
  if (body.kind === "raw") {
    if (!d.isServiceKey(authorization)) return json(403, { error: "server_only" });
    const to = String(body.to ?? ""), subject = String(body.subject ?? ""), html = String(body.html ?? "");
    if (!EMAIL.test(to) || !subject || !html) return json(400, { error: "to_subject_html_required" });
    try { await d.send({ to, toName: typeof body.toName === "string" ? body.toName : undefined, subject: subject.slice(0, 200), html }); await d.log({ sent_by: null, kind: "raw", to_email: to, meeting_id: null, status: "sent" }); return json(200, { sent: 1 }); }
    catch (e) { await d.log({ sent_by: null, kind: "raw", to_email: to, meeting_id: null, status: "failed", error: "send_failed" }).catch(() => {}); return json(502, { error: "email_unavailable", detail: String((e as Error)?.message ?? e).slice(0, 200) }); }   // the server's own caller may see why; a person never does
  }

  if (!["meeting_invite", "meeting_reminder", "meeting_summary", "meeting_updated", "meeting_cancelled"].includes(String(body.kind))) return json(400, { error: "unknown_kind" });
  const isServer = d.isServiceKey(authorization);
  const user = isServer && body.kind === "meeting_summary" ? { id: "server" } : await d.getUser(authorization).catch(() => null);
  if (!user) return json(401, { error: "sign_in_required" });
  const meetingId = typeof body.meeting_id === "string" ? body.meeting_id : "";
  if (!UUID.test(meetingId)) return json(400, { error: "meeting_id_invalid" });
  // the notes of a meeting: to everyone who was in it; asked for by the server after the meeting, or by the host
  if (body.kind === "meeting_summary") {
    const sm = await d.loadSummary(meetingId).catch(() => null);
    if (!sm || (!isServer && sm.host_id !== user.id)) return json(404, { error: "meeting_not_found" });
    if (!sm.notes) return json(422, { error: "no_notes_yet" });
    const sender = isServer ? null : user.id;
    if (!isServer) { const hourAgo = new Date(d.now().getTime() - 3600_000).toISOString(); if ((await d.sentSince(user.id, hourAgo, meetingId)) + sm.attendees.length > LIMIT_PER_MEETING_PER_HOUR) return json(429, { error: "too_many_emails" }); }
    const people = sm.attendees.filter((g) => g.email && EMAIL.test(g.email) && !RESERVED.test(g.email));
    let sent = 0; const failed: string[] = [];
    for (const g of people) {
      const r = renderSummaryMail({ title: sm.title, kind: sm.kind, notes: sm.notes, guestName: g.name, appUrl: d.appUrl, meetingId });
      try { await d.send({ to: g.email!, toName: g.name, subject: r.subject, html: r.html, text: r.text }); sent++; await d.log({ sent_by: sender, kind: "meeting_summary", to_email: g.email!, meeting_id: meetingId, status: "sent" }); }
      catch { failed.push(g.name || "an attendee"); await d.log({ sent_by: sender, kind: "meeting_summary", to_email: g.email!, meeting_id: meetingId, status: "failed", error: "send_failed" }).catch(() => {}); }
    }
    return json(sent === 0 && people.length > 0 ? 502 : 200, { sent, failed, skipped: sm.attendees.length - people.length });
  }
  const change = body.kind === "meeting_updated" ? "updated" as const : body.kind === "meeting_cancelled" ? "cancelled" as const : undefined;
  const m = await d.loadMeeting(meetingId, !!change).catch(() => null);
  // a meeting that is not theirs looks the same as one that does not exist
  if (!m || m.host_id !== user.id) return json(404, { error: "meeting_not_found" });
  if (change === "cancelled" ? !m.cancelled : m.status !== "open") return json(409, { error: change === "cancelled" ? "meeting_not_cancelled" : "meeting_ended" });

  const hourAgo = new Date(d.now().getTime() - 3600_000).toISOString();
  const [bySender, byMeeting] = await Promise.all([d.sentSince(user.id, hourAgo), d.sentSince(user.id, hourAgo, meetingId)]);
  const guests = m.guests.filter((g) => g.email && EMAIL.test(g.email) && !RESERVED.test(g.email));
  if (bySender + guests.length > LIMIT_PER_SENDER_PER_HOUR || byMeeting + guests.length > LIMIT_PER_MEETING_PER_HOUR) return json(429, { error: "too_many_emails" });

  const reminder = body.kind === "meeting_reminder";
  let sent = 0; const failed: string[] = [];
  for (const g of guests) {
    const r: Rendered = renderMeetingMail({ meeting: m.mail, hostName: m.host_name, guestName: g.name, reminder, appUrl: d.appUrl, now: d.now(), change });
    try {
      await d.send({ to: g.email!, toName: g.name, subject: r.subject, html: r.html, text: r.text, attachments: r.ics ? [{ filename: "meeting.ics", content: r.ics, contentType: `text/calendar; charset=utf-8; method=${change === "cancelled" ? "CANCEL" : "PUBLISH"}` }] : undefined });
      sent++; await d.log({ sent_by: user.id, kind: String(body.kind), to_email: g.email!, meeting_id: meetingId, status: "sent" });
    } catch {
      failed.push(g.name || "a guest"); await d.log({ sent_by: user.id, kind: String(body.kind), to_email: g.email!, meeting_id: meetingId, status: "failed", error: "send_failed" }).catch(() => {});
    }
  }
  const skipped = m.guests.length - guests.length;
  return json(sent === 0 && guests.length > 0 ? 502 : 200, { sent, failed, skipped });
}

/**
 * Sends the app's emails. This function is NOT a general mail relay: a signed-in person can only ask for the invitation or reminder of a meeting they host, which goes to the people invited to
 * it with words fixed here; the per-person and per-meeting rates are limited; every send is logged. Raw sending (any recipient, any words) exists only for the server itself, by the service key.
 * Nothing in this file touches the network or Deno directly, so it is tested as plain code.
 */
import { renderGuestInviteMail, renderMeetingMail, renderSummaryMail, type MailMeeting, type Rendered } from "./render.ts";

export interface Guest { id: string; email: string | null; name: string; /** a person without an account */ guest?: boolean }
export interface Invite { email: string; name: string; token: string; emailed: boolean }
export interface LoadedMeeting { host_id: string; host_name: string; host?: Guest; invites?: Invite[]; status: string; cancelled?: boolean; mail: MailMeeting; guests: Guest[] }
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
  /** records that these personal invitations have been emailed */
  markInvited: (meetingId: string, emails: string[]) => Promise<void>;
  log: (e: { sent_by: string | null; kind: string; to_email: string; meeting_id: string | null; status: "sent" | "failed"; error?: string }) => Promise<void>;
  send: (m: Mail) => Promise<void>;
  appUrl: string;
  now: () => Date;
}

/** is this the server's own key? An exact match with the secret key it was given, compared in constant time, and nothing else: a token that merely claims to be the server's (a signed-looking token with role service_role) is never believed, because this function checks its own callers */
export function isServerToken(authorization: string, serviceKey: string | undefined): boolean {
  const t = authorization.replace(/^Bearer\s+/i, "");
  if (!serviceKey || serviceKey.length < 20 || t.length !== serviceKey.length) return false;
  let r = 0; for (let i = 0; i < t.length; i++) r |= t.charCodeAt(i) ^ serviceKey.charCodeAt(i); return r === 0;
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

  if (!["meeting_invite", "meeting_reminder", "meeting_summary", "meeting_updated", "meeting_cancelled", "meeting_guest_invite"].includes(String(body.kind))) return json(400, { error: "unknown_kind" });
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
      const r = renderSummaryMail({ title: sm.title, kind: sm.kind, notes: sm.notes, guestName: g.name, appUrl: d.appUrl, meetingId, guest: g.guest });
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
  const usable = (e: string | null | undefined): e is string => !!e && EMAIL.test(e) && !RESERVED.test(e);
  const personal = body.kind === "meeting_guest_invite";
  if (personal && !["open", "board", "admin_employer"].includes(m.mail.kind)) return json(409, { error: "meeting_not_invitable" });
  // who gets this email: the people invited with an account; or, for a personal invitation, the people invited by address (only those not yet emailed, unless asked to send again)
  const guests = personal ? [] : m.guests.filter((g) => usable(g.email));
  const invites = personal ? (m.invites ?? []).filter((i) => usable(i.email) && (body.resend === true || !i.emailed)) : [];
  const hostCopy = body.kind === "meeting_invite" && usable(m.host?.email) ? m.host! : null;                  // the host is sent the link too, so a lost laptop never means a lost link
  const count = guests.length + invites.length + (hostCopy ? 1 : 0);
  if (bySender + count > LIMIT_PER_SENDER_PER_HOUR || byMeeting + count > LIMIT_PER_MEETING_PER_HOUR) return json(429, { error: "too_many_emails" });

  const reminder = body.kind === "meeting_reminder";
  let sent = 0; const failed: string[] = []; const emailed: string[] = []; let hostSent = false;
  const attach = (r: Rendered, method = change === "cancelled" ? "CANCEL" : "PUBLISH") => (r.ics ? [{ filename: "meeting.ics", content: r.ics, contentType: `text/calendar; charset=utf-8; method=${method}` }] : undefined);
  for (const g of guests) {
    const r: Rendered = renderMeetingMail({ meeting: m.mail, hostName: m.host_name, guestName: g.name, reminder, appUrl: d.appUrl, now: d.now(), change });
    try {
      await d.send({ to: g.email!, toName: g.name, subject: r.subject, html: r.html, text: r.text, attachments: attach(r) });
      sent++; await d.log({ sent_by: user.id, kind: String(body.kind), to_email: g.email!, meeting_id: meetingId, status: "sent" });
    } catch {
      failed.push(g.name || "a guest"); await d.log({ sent_by: user.id, kind: String(body.kind), to_email: g.email!, meeting_id: meetingId, status: "failed", error: "send_failed" }).catch(() => {});
    }
  }
  for (const i of invites) {
    const r = renderGuestInviteMail({ meeting: m.mail, hostName: m.host_name, guestName: i.name, token: i.token, appUrl: d.appUrl, now: d.now() });
    try {
      await d.send({ to: i.email, toName: i.name || undefined, subject: r.subject, html: r.html, text: r.text, attachments: attach(r) });
      sent++; emailed.push(i.email); await d.log({ sent_by: user.id, kind: "meeting_guest_invite", to_email: i.email, meeting_id: meetingId, status: "sent" });
    } catch {
      failed.push(i.name || i.email); await d.log({ sent_by: user.id, kind: "meeting_guest_invite", to_email: i.email, meeting_id: meetingId, status: "failed", error: "send_failed" }).catch(() => {});
    }
  }
  if (emailed.length) await d.markInvited(meetingId, emailed).catch(() => {});
  if (hostCopy) {
    const others = [...m.guests.map((g) => g.name), ...(m.invites ?? []).map((i) => i.name || i.email)].filter(Boolean);
    const r = renderMeetingMail({ meeting: m.mail, hostName: m.host_name, guestName: hostCopy.name, reminder: false, appUrl: d.appUrl, now: d.now(), asHost: true, others });
    try { await d.send({ to: hostCopy.email!, toName: hostCopy.name, subject: r.subject, html: r.html, text: r.text, attachments: attach(r) }); hostSent = true; await d.log({ sent_by: user.id, kind: "meeting_invite_host", to_email: hostCopy.email!, meeting_id: meetingId, status: "sent" }); }
    catch { await d.log({ sent_by: user.id, kind: "meeting_invite_host", to_email: hostCopy.email!, meeting_id: meetingId, status: "failed", error: "send_failed" }).catch(() => {}); }
  }
  const skipped = personal ? (m.invites ?? []).length - invites.length : m.guests.length - guests.length;
  const asked = guests.length + invites.length;
  return json(sent === 0 && asked > 0 ? 502 : 200, { sent, failed, skipped, host_copy: hostSent });
}

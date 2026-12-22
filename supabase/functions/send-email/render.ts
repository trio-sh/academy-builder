/**
 * The words of a meeting invitation or reminder email. Pure: nothing here touches the network, so it is tested as plain code. Everything a person typed (titles, names) is escaped before it goes
 * into the page, and times are shown in the organiser's zone and in UTC (the guest's own zone is not known here; the attached calendar file shows it in theirs).
 */
import { buildIcs, type IcsEvent } from "./ics.ts";

export const KIND_LABEL: Record<string, string> = { board: "Board meeting", mentor_candidate: "Mentor and candidate meeting", admin_employer: "Meeting with the administration" };
export interface Occurrence { meeting_id: string; starts_at: string | null; duration_minutes: number | null; timezone: string | null; series_index: number | null; schedule_version?: number | null }
export interface MailMeeting { kind: string; title: string; waiting_room: boolean; occurrences: Occurrence[] }

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const stripBreaks = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

export function whenText(o: Occurrence): string {
  if (!o.starts_at) return "Starts when the host opens it. Use the link when you are ready.";
  const d = new Date(o.starts_at);
  const fmt = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short" }).format(d);
  const org = o.timezone ? fmt(o.timezone) : null, utc = fmt("UTC");
  return org && o.timezone !== "UTC" ? `${org} (${utc})` : utc;
}

export interface Rendered { subject: string; html: string; text: string; ics: string | null }
export type Change = "updated" | "cancelled";
export function renderMeetingMail(a: { meeting: MailMeeting; hostName: string; guestName: string; reminder: boolean; appUrl: string; now?: Date; change?: Change; /** the host's own copy: "your meeting", with the link to keep */ asHost?: boolean; others?: string[] }): Rendered {
  const { meeting, hostName, guestName, reminder, appUrl, change, asHost, others } = a;
  const base = appUrl.replace(/\/+$/, "");
  const link = (o: Occurrence) => `${base}/meet/${o.meeting_id}`;
  const occ = [...meeting.occurrences].sort((x, y) => (x.series_index ?? 0) - (y.series_index ?? 0));
  const title = stripBreaks(meeting.title);
  const kind = KIND_LABEL[meeting.kind] ?? "Meeting";
  const first = occ[0];
  const subject = `${asHost && !change ? "Your meeting" : change === "cancelled" ? "Cancelled" : change === "updated" ? "Time changed" : reminder ? "Reminder" : "Invitation"}: ${title}${first?.starts_at ? ` · ${whenText(first).split(" (")[0]}` : ""}`.slice(0, 200);
  const lines = occ.map((o) => `<li style="margin:0 0 8px"><strong>${esc(whenText(o))}</strong>${o.duration_minutes ? ` · ${o.duration_minutes} minutes` : ""}${change === "cancelled" ? "" : `<br><a href="${esc(link(o))}">${esc(link(o))}</a>`}</li>`).join("");
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#14142b;line-height:1.5">
<p>Hello ${esc(guestName || "there")},</p>
<p>${asHost && !change ? `Here is the link to the ${esc(kind.toLowerCase())} you started on The 3rd Academy: <strong>${esc(title)}</strong>. Keep this email: if you lose your place, the link below brings you back to it.${others?.length ? ` Invited: ${esc(others.join(", "))}.` : ""}` : change === "cancelled" ? `<strong>${esc(hostName || "A colleague")}</strong> has <strong>cancelled</strong> the ${esc(kind.toLowerCase())} on The 3rd Academy: <strong>${esc(title)}</strong>. Nothing else is needed from you.` : change === "updated" ? `<strong>${esc(hostName || "A colleague")}</strong> has <strong>changed the time</strong> of the ${esc(kind.toLowerCase())} on The 3rd Academy: <strong>${esc(title)}</strong>. The new time is below. Please use it instead of the earlier one.` : `${reminder ? "A reminder: " : ""}<strong>${esc(hostName || "A colleague")}</strong> ${reminder ? "has a" : "has invited you to a"} ${esc(kind.toLowerCase())} on The 3rd Academy: <strong>${esc(title)}</strong>.`}</p>
<ul style="padding-left:18px">${lines}</ul>
${change === "cancelled" ? `<p>The calendar file attached removes it from your calendar.</p>` : `${meeting.waiting_room ? `<p>This meeting uses a waiting room, so the host will let you in when you arrive.</p>` : ""}
<p>Sign in to The 3rd Academy with this email address, then open the link${occ.length > 1 ? " for the meeting you want" : ""}. Your browser will ask to use your camera and microphone.${occ.some((o) => o.starts_at) ? " You can come in from 15 minutes before the start." : ""}</p>
${occ.some((o) => o.starts_at) ? `<p>A calendar file is attached so the time shows correctly in your own time zone${change === "updated" ? " and replaces the earlier entry" : ""}.</p>` : ""}`}
<p style="color:#555;font-size:12px">The 3rd Academy · this message was sent because ${esc(hostName || "a host")} invited you. If it was not meant for you, you can ignore it.</p>
</body></html>`;
  const text = [`Hello ${guestName || "there"},`, "", asHost && !change ? `Here is the link to the ${kind.toLowerCase()} you started on The 3rd Academy: ${title}. Keep this email: if you lose your place, the link brings you back to it.${others?.length ? ` Invited: ${others.join(", ")}.` : ""}` : change === "cancelled" ? `${hostName || "A colleague"} has cancelled the ${kind.toLowerCase()} on The 3rd Academy: ${title}. Nothing else is needed from you.` : change === "updated" ? `${hostName || "A colleague"} has changed the time of the ${kind.toLowerCase()} on The 3rd Academy: ${title}. The new time is below; please use it instead of the earlier one.` : `${reminder ? "A reminder: " : ""}${hostName || "A colleague"} ${reminder ? "has a" : "has invited you to a"} ${kind.toLowerCase()} on The 3rd Academy: ${title}.`, "",
    ...occ.map((o) => `${whenText(o)}${o.duration_minutes ? ` (${o.duration_minutes} minutes)` : ""}${change === "cancelled" ? "" : `\n${link(o)}`}`), "",
    ...(change === "cancelled" ? [] : [meeting.waiting_room ? "This meeting uses a waiting room, so the host will let you in when you arrive.\n" : "", "Sign in to The 3rd Academy with this email address, then open the link."])].filter((x) => x !== undefined).join("\n");
  const events: IcsEvent[] = occ.filter((o) => o.starts_at).map((o) => ({ uid: o.meeting_id, start: o.starts_at!, durationMin: o.duration_minutes ?? 60, title, url: link(o), organiserTz: o.timezone, sequence: o.schedule_version ?? 0, cancelled: change === "cancelled", description: `${kind}, hosted by ${stripBreaks(hostName || "")}` }));
  return { subject, html, text, ics: events.length ? buildIcs(events, a.now) : null };
}

/** the notes of a meeting, sent to the people who were in it */
export function renderSummaryMail(a: { title: string; kind: string; notes: string; guestName: string; appUrl: string; meetingId: string; /** a guest without an account cannot open the meeting page */ guest?: boolean }): Rendered {
  const link = `${a.appUrl.replace(/\/+$/, "")}/meet/${a.meetingId}`;
  const title = stripBreaks(a.title);
  const kind = KIND_LABEL[a.kind] ?? "Meeting";
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#14142b;line-height:1.5">
<p>Hello ${esc(a.guestName || "there")},</p>
<p>Here are the notes from the ${esc(kind.toLowerCase())} <strong>${esc(title)}</strong>, which you were in. The attendance list was recorded by the system. The rest was made automatically by AI from the meeting transcript, so please check it.</p>
<pre style="white-space:pre-wrap;font-family:inherit;background:#f4f4f8;padding:12px;border-radius:6px">${esc(a.notes)}</pre>
${a.guest ? `<p>You joined this meeting as a guest, without an account. If you would like one, you can create an account on The 3rd Academy here: <a href="${esc(a.appUrl.replace(/\/+$/, ""))}/get-started">${esc(a.appUrl.replace(/\/+$/, ""))}/get-started</a></p>` : `<p>The full transcript is on the meeting page, for the people who were in the meeting: <a href="${esc(link)}">${esc(link)}</a></p>`}
<p style="color:#555;font-size:12px">The 3rd Academy · sent because you were in this meeting.</p>
</body></html>`;
  const text = `Hello ${a.guestName || "there"},\n\nNotes from the ${kind.toLowerCase()} ${title}, the attendance list recorded by the system, the rest made automatically by AI from the transcript (please check it):\n\n${a.notes}${a.guest ? `\n\nYou joined this meeting as a guest, without an account. If you would like one, you can create an account on The 3rd Academy here: ${a.appUrl.replace(/\/+$/, "")}/get-started\n` : `\n\nThe full transcript: ${link}\n`}`;
  return { subject: `Meeting notes: ${title}`.slice(0, 200), html, text, ics: null };
}

/** a personal invitation for a person without an account: their own link (no sign-in; they give a name and join), the time, and a calendar file */
export function renderGuestInviteMail(a: { meeting: MailMeeting; hostName: string; guestName: string; token: string; appUrl: string; now?: Date }): Rendered {
  const { meeting, hostName, guestName, token } = a; const base = a.appUrl.replace(/\/+$/, "");
  const o = meeting.occurrences[0]; const title = stripBreaks(meeting.title); const kind = KIND_LABEL[meeting.kind] ?? "Meeting";
  const link = `${base}/join/${o?.meeting_id ?? ""}#k=${token}`;
  const when = o ? whenText(o) : ""; const dur = o?.duration_minutes ? ` · ${o.duration_minutes} minutes` : "";
  const subject = `Invitation: ${title}${o?.starts_at ? ` · ${when.split(" (")[0]}` : ""}`.slice(0, 200);
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#14142b;line-height:1.5">
<p>Hello ${esc(guestName || "there")},</p>
<p><strong>${esc(hostName || "A colleague")}</strong> has invited you to a ${esc(kind.toLowerCase())} on The 3rd Academy: <strong>${esc(title)}</strong>.</p>
<p><strong>${esc(when)}</strong>${esc(dur)}</p>
<p>You do not need an account. Open your personal link, type your name, and join:<br><a href="${esc(link)}">${esc(link)}</a></p>
<p>Your browser will ask to use your camera and microphone.${o?.starts_at ? " You can come in from 15 minutes before the start." : ""} The link is yours: please do not forward it. After the meeting you will be emailed the minutes.</p>
${o?.starts_at ? `<p>A calendar file is attached so the time shows correctly in your own time zone.</p>` : ""}
<p style="color:#555;font-size:12px">The 3rd Academy · sent because ${esc(hostName || "a host")} invited this address. If it was not meant for you, you can ignore it.</p>
</body></html>`;
  const text = [`Hello ${guestName || "there"},`, "", `${hostName || "A colleague"} has invited you to a ${kind.toLowerCase()} on The 3rd Academy: ${title}.`, `${when}${dur}`, "", "You do not need an account. Open your personal link, type your name, and join:", link, "", "The link is yours: please do not forward it. After the meeting you will be emailed the minutes."].join("\n");
  const events: IcsEvent[] = o?.starts_at ? [{ uid: o.meeting_id, start: o.starts_at, durationMin: o.duration_minutes ?? 60, title, url: link, organiserTz: o.timezone, sequence: o.schedule_version ?? 0, description: `${kind}, hosted by ${stripBreaks(hostName || "")}` }] : [];
  return { subject, html, text, ics: events.length ? buildIcs(events, a.now) : null };
}

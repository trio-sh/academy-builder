/** Asking the server to email a meeting's invitation or reminder, and saying in plain words what happened. */
import { supabase } from "@/integrations/supabase/client";

export type MailKind = "meeting_invite" | "meeting_reminder" | "meeting_updated" | "meeting_cancelled" | "meeting_guest_invite";
export interface MailResult { ok: boolean; message: string }

/** The words for what the email function answered (its status and JSON body). Pure, so it is tested. */
export function describeMail(status: number, body: any, reminder = false, kind?: MailKind): MailResult {
  const noun = kind === "meeting_updated" ? "update" : kind === "meeting_cancelled" ? "cancellation notice" : reminder ? "reminder" : "invitation";
  if (status === 200) {
    const sent = Number(body?.sent ?? 0), skipped = Number(body?.skipped ?? 0), failed: string[] = Array.isArray(body?.failed) ? body.failed : [];
    if (sent === 0) return { ok: false, message: skipped > 0 ? `Nobody was emailed: the people you invited have no email address on file that can receive mail.` : `There was nobody to email.` };
    const parts = [`${sent} ${noun}${sent === 1 ? "" : "s"} sent`];
    if (body?.host_copy === true) parts.push("a copy of the link is in your own inbox");
    if (failed.length) parts.push(`could not reach ${failed.join(", ")}`);
    if (skipped) parts.push(`${skipped} without a usable address`);
    return { ok: failed.length === 0, message: parts.join("; ") + "." };
  }
  if (status === 401) return { ok: false, message: "Sign in again to send email." };
  if (status === 404) return { ok: false, message: "Only the person who started the meeting can email its invitations." };
  if (status === 409 && kind === "meeting_guest_invite") return { ok: false, message: "A mentor and candidate meeting is only for the two of you, so it cannot take guests." };
  if (status === 409) return { ok: false, message: kind === "meeting_cancelled" ? "That meeting is not cancelled, so no email was sent." : "This meeting has ended, so no email was sent." };
  if (status === 429) return { ok: false, message: "Too many emails sent for now. Try again in an hour." };
  return { ok: false, message: "The email could not be sent right now. The meeting is saved; share its link instead and try the email again later." };
}

export async function sendMeetingEmail(meetingId: string, kind: MailKind = "meeting_invite", extra: Record<string, unknown> = {}): Promise<MailResult> {
  try {
    const { data, error } = await supabase.functions.invoke("send-email", { body: { kind, meeting_id: meetingId, ...extra } });
    if (error) {
      const res = (error as { context?: Response }).context;
      const body = res && typeof res.json === "function" ? await res.json().catch(() => null) : null;
      return describeMail(res?.status ?? 502, body, kind === "meeting_reminder", kind);
    }
    return describeMail(200, data, kind === "meeting_reminder", kind);
  } catch { return describeMail(502, null, kind === "meeting_reminder", kind); }
}

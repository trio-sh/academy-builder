/** Inviting people by email address, with or without an account. Pure, so it is tested as plain code. */
import type { MeetingKind } from "./logic";

export interface GuestInvite { email: string; name?: string }
/** the kinds of meeting that can take a guest by address: not the one-to-one between a mentor and a candidate */
export const GUEST_KINDS: MeetingKind[] = ["open", "board", "admin_employer"];
/** a meeting can be reopened for a day after it ended (the database holds the same rule) */
export const REOPEN_WINDOW_MS = 24 * 3600 * 1000;
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/;

/** addresses typed or pasted (commas, semicolons, spaces or new lines between them; "Name <a@b.c>" accepted): the new valid ones, lower-cased and de-duplicated against `existing`, and the ones that are not addresses */
export function parseGuestEmails(text: string, existing: GuestInvite[]): { added: GuestInvite[]; rejected: string[] } {
  const seen = new Set(existing.map((g) => g.email)); const added: GuestInvite[] = []; const rejected: string[] = [];
  for (const raw of text.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)) {
    const m = /^(.*?)\s*<([^<>]+)>$/.exec(raw); const email = (m ? m[2] : raw).trim().toLowerCase(); const name = m ? m[1].replace(/^["']|["']$/g, "").trim().slice(0, 60) : "";
    if (!EMAIL.test(email) || email.length > 254) { rejected.push(raw); continue; }
    if (seen.has(email)) continue; seen.add(email); added.push(name ? { email, name } : { email });
  }
  return { added, rejected };
}

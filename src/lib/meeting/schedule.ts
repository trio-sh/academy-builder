/**
 * Scheduling: a meeting's start is a real instant (stored in UTC) that is shown to each person in their own time zone and in the organiser's; a recurring meeting keeps the same clock time
 * in the organiser's zone across daylight saving changes (so "every Tuesday at 14:00" stays 14:00 there, and its UTC time moves); the calendar file carries every occurrence as its own event.
 * All zone arithmetic uses the browser's own time zone rules (Intl), never a hard-coded offset.
 */
export type Recurrence = "none" | "daily" | "weekly" | "biweekly" | "monthly";
export const RECURRENCES: { value: Recurrence; label: string }[] = [
  { value: "none", label: "Once" }, { value: "daily", label: "Every day" }, { value: "weekly", label: "Every week" }, { value: "biweekly", label: "Every two weeks" }, { value: "monthly", label: "Every month" },
];
export const MAX_OCCURRENCES = 26;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** minutes by which a zone is ahead of UTC at an instant */
export function zoneOffsetMinutes(instant: Date, tz: string): number {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const p = Object.fromEntries(f.formatToParts(instant).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

/** the instant at which the wall clock in a zone reads this date and time (a time that does not exist, in the hour a clock springs forward, moves on by that hour) */
export function wallToInstant(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let off = zoneOffsetMinutes(new Date(guess), tz);
  let t = guess - off * 60000;
  const off2 = zoneOffsetMinutes(new Date(t), tz);
  if (off2 !== off) { off = off2; t = guess - off * 60000; }
  return new Date(t);
}

export interface Wall { date: string; time: string }       // "2027-03-09", "14:00"
const parseWall = (w: Wall) => { const [y, mo, d] = w.date.split("-").map(Number); const [h, mi] = w.time.split(":").map(Number); return { y, mo, d, h, mi }; };
const daysIn = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

/** every start of a series as UTC instants, the same clock time in the organiser's zone each time */
export function occurrences(start: Wall, tz: string, rec: Recurrence, count: number): Date[] {
  const { y, mo, d, h, mi } = parseWall(start);
  const n = rec === "none" ? 1 : Math.max(1, Math.min(count, MAX_OCCURRENCES));
  const out: Date[] = [];
  for (let i = 0; i < n; i++) {
    let yy = y, mm = mo, dd = d;
    if (rec === "daily" || rec === "weekly" || rec === "biweekly") {
      const step = rec === "daily" ? 1 : rec === "weekly" ? 7 : 14;
      const t = new Date(Date.UTC(y, mo - 1, d + i * step)); yy = t.getUTCFullYear(); mm = t.getUTCMonth() + 1; dd = t.getUTCDate();
    } else if (rec === "monthly") {
      const idx = mo - 1 + i; yy = y + Math.floor(idx / 12); mm = (idx % 12) + 1; dd = Math.min(d, daysIn(yy, mm));
    }
    out.push(wallToInstant(yy, mm, dd, h, mi, tz));
  }
  return out;
}

export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** "Tue 12 Jan 2027, 14:00 MST" in a given zone */
export function formatIn(instant: Date | string, tz: string, locale = "en-CA"): string {
  return new Intl.DateTimeFormat(locale, { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short" }).format(new Date(instant));
}
/** the time for the viewer, and, when the organiser's zone differs, the organiser's too */
export function formatWhen(instant: Date | string, viewerTz: string, organiserTz?: string | null): string {
  const mine = formatIn(instant, viewerTz);
  return organiserTz && organiserTz !== viewerTz ? `${mine} (${formatIn(instant, organiserTz)} for the organiser)` : mine;
}

/** what a person should be told about a meeting that has a start: nothing yet, soon (within 15 minutes), now (it has started and is not over), or over */
export function reminderState(startsAt: string | Date | null, durationMin: number | null, now: Date = new Date()): "later" | "soon" | "now" | "over" {
  if (!startsAt) return "later";
  const s = new Date(startsAt).getTime(), t = now.getTime(), end = s + (durationMin ?? 60) * 60000;
  if (t >= end) return "over";
  if (t >= s - 2 * 60000) return "now";
  return t >= s - 15 * 60000 ? "soon" : "later";
}

// --- calendar file: one implementation, shared with the email function (supabase/functions/send-email/ics.ts)
export { buildIcs, fold, type IcsEvent } from "../../../supabase/functions/send-email/ics";

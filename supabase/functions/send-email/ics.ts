/** The calendar file for one or more meetings (shared by the screens and the email function, so an invitation's attachment and the "add to calendar" button are the same file). Pure: no Deno or browser APIs. */
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const icsDate = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
/** lines longer than 75 bytes are folded, as the calendar format requires */
export function fold(line: string): string {
  const enc = new TextEncoder(); if (enc.encode(line).length <= 75) return line;
  const parts: string[] = []; let cur = "", bytes = 0, limit = 75;
  for (const ch of line) { const b = enc.encode(ch).length; if (bytes + b > limit) { parts.push(cur); cur = ch; bytes = b; limit = 74; } else { cur += ch; bytes += b; } }
  parts.push(cur);
  return parts.join("\r\n ");
}
export interface IcsEvent { uid: string; start: Date | string; durationMin: number; title: string; description?: string; url: string; organiserTz?: string | null; sequence?: number; cancelled?: boolean }
export function buildIcs(events: IcsEvent[], now: Date = new Date()): string {
  const L: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//The 3rd Academy//Meetings//EN", "CALSCALE:GREGORIAN", events.length > 0 && events.every((e) => e.cancelled) ? "METHOD:CANCEL" : "METHOD:PUBLISH"];
  for (const e of events) {
    const s = new Date(e.start), end = new Date(s.getTime() + e.durationMin * 60000);
    L.push("BEGIN:VEVENT", `UID:${e.uid}@the3rdacademy.com`, `DTSTAMP:${icsDate(now)}`, `DTSTART:${icsDate(s)}`, `DTEND:${icsDate(end)}`, `SUMMARY:${esc(e.title)}`,
      `DESCRIPTION:${esc([e.description ?? "", `Join: ${e.url}`, e.organiserTz ? `Organiser's time zone: ${e.organiserTz}` : ""].filter(Boolean).join("\n"))}`,
      `LOCATION:${esc(e.url)}`, `URL:${e.url}`, `SEQUENCE:${Math.max(0, Math.floor(e.sequence ?? 0))}`, e.cancelled ? "STATUS:CANCELLED" : "STATUS:CONFIRMED", "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(e.title)} starts in 15 minutes`, "TRIGGER:-PT15M", "END:VALARM", "END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

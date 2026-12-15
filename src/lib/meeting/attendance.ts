/** The attendance report: rows from the server grouped by meeting and by person, and the spreadsheet file. Pure, so it is tested. */
export interface AttRow { meeting_id: string; meeting_title: string; meeting_kind: string; held_at: string; person_id: string; display_name: string; is_guest: boolean; member_role: string; first_joined_at: string; left_at: string; minutes: number }
export interface MeetingGroup { meeting_id: string; title: string; kind: string; held_at: string; people: AttRow[] }
export interface PersonTotal { person_id: string; name: string; is_guest: boolean; meetings: number; minutes: number; last: string }

export function byMeeting(rows: AttRow[]): MeetingGroup[] {
  const m = new Map<string, MeetingGroup>();
  for (const r of rows) { const g = m.get(r.meeting_id) ?? { meeting_id: r.meeting_id, title: r.meeting_title, kind: r.meeting_kind, held_at: r.held_at, people: [] }; g.people.push(r); m.set(r.meeting_id, g); }
  return [...m.values()].sort((a, b) => b.held_at.localeCompare(a.held_at));
}
export function byPerson(rows: AttRow[]): PersonTotal[] {
  const m = new Map<string, PersonTotal>();
  for (const r of rows) {
    const t = m.get(r.person_id) ?? { person_id: r.person_id, name: r.display_name, is_guest: r.is_guest, meetings: 0, minutes: 0, last: r.held_at };
    t.meetings += 1; t.minutes += r.minutes; if (r.held_at > t.last) { t.last = r.held_at; t.name = r.display_name; } m.set(r.person_id, t);
  }
  return [...m.values()].sort((a, b) => b.meetings - a.meetings || b.minutes - a.minutes || a.name.localeCompare(b.name));
}
/** one cell, safe to open in a spreadsheet: quoted, and a cell that would be read as a formula is made plain text */
export const csvCell = (v: unknown): string => { let t = String(v ?? "").replace(/\r?\n/g, " "); if (/^[=+\-@\t]/.test(t)) t = "'" + t; return /[",]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
export function toCsv(rows: AttRow[]): string {
  const head = ["Meeting", "Kind", "Date (UTC)", "Person", "Role", "Account", "Came in (UTC)", "Last seen or left (UTC)", "Minutes"];
  const line = (r: AttRow) => [r.meeting_title, r.meeting_kind, r.held_at.slice(0, 10), r.display_name, r.member_role === "host" ? "host" : "attendee", r.is_guest ? "guest, no account" : "account", r.first_joined_at.slice(0, 19).replace("T", " "), r.left_at.slice(0, 19).replace("T", " "), r.minutes].map(csvCell).join(",");
  return [head.join(","), ...rows.map(line)].join("\r\n") + "\r\n";
}

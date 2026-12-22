/** The outline of the minutes of a meeting: the headings the AI writes under, and what to write under each. Pure, so it is tested as plain code. */
export interface OutlineSection { title: string; guidance: string }
export type OutlineScope = "default" | "board" | "admin_employer" | "mentor_candidate" | "open";

/** the standard outline; the server holds the same list (a test keeps the two identical) */
export const DEFAULT_OUTLINE: OutlineSection[] = [
  { title: "Summary", guidance: "3 to 6 lines: what the meeting was about, what was achieved, and the overall outcome" },
  { title: "Key points by speaker", guidance: "for each person who spoke, their main points, each line starting '- Name: '" },
  { title: "Decisions", guidance: "each decision, who proposed it and who agreed or objected, if said" },
  { title: "Action items", guidance: "each as '- Owner: task (due: date as said, or not stated)'; if the owner was not said, write 'Owner not stated'" },
  { title: "Open questions", guidance: "questions, risks or disagreements left unresolved, with who raised them" },
  { title: "Dates and numbers mentioned", guidance: "every date, deadline, number or amount mentioned, with who said it and what it was about" },
];
export const SCOPES: { value: OutlineScope; label: string; help: string }[] = [
  { value: "default", label: "All meetings", help: "Used for every kind of meeting that has no outline of its own." },
  { value: "board", label: "Board meetings", help: "Board meetings only." },
  { value: "admin_employer", label: "Administrator and employer meetings", help: "Meetings between an administrator and employers." },
  { value: "mentor_candidate", label: "Mentor and candidate meetings", help: "Only used when both people agreed to a transcript." },
  { value: "open", label: "Meetings with guests", help: "Meetings anyone can join with a link." },
];
export const MIN_SECTIONS = 2, MAX_SECTIONS = 12, MAX_TITLE = 60, MAX_GUIDANCE = 200;
const RESERVED = ["in attendance", "polls"];

/** what is wrong with an outline, in plain words, per row (index) and overall; an empty result means it can be saved */
export function outlineProblems(rows: OutlineSection[]): { overall: string | null; rows: Record<number, string> } {
  const out: Record<number, string> = {}; const seen = new Map<string, number>(); let overall: string | null = null;
  if (rows.length < MIN_SECTIONS || rows.length > MAX_SECTIONS) overall = `An outline has ${MIN_SECTIONS} to ${MAX_SECTIONS} headings.`;
  rows.forEach((r, i) => {
    const t = r.title.trim(), g = r.guidance.trim();
    if (!t) out[i] = "Give this heading a title.";
    else if (t.length > MAX_TITLE) out[i] = `The title can be up to ${MAX_TITLE} characters.`;
    else if (RESERVED.includes(t.toLowerCase())) out[i] = `"${t}" is added for you, so leave it out.`;
    else if (/[<>\u0000-\u001F\u007F]/.test(t + g)) out[i] = "Leave out < and > and special characters.";
    else if (g.length > MAX_GUIDANCE) out[i] = `The guidance can be up to ${MAX_GUIDANCE} characters.`;
    else if (seen.has(t.toLowerCase())) out[i] = "Each heading needs a different title.";
    if (t) seen.set(t.toLowerCase(), i);
  });
  return { overall, rows: out };
}
export const outlineOk = (rows: OutlineSection[]) => { const p = outlineProblems(rows); return !p.overall && Object.keys(p.rows).length === 0; };
/** the rows as the database wants them (guidance left out when empty) */
export const outlinePayload = (rows: OutlineSection[]) => rows.map((r) => (r.guidance.trim() ? { title: r.title.trim(), guidance: r.guidance.trim() } : { title: r.title.trim() }));
/** what the database sent back, or the standard outline if it holds none or something unreadable */
export function outlineFromDb(v: unknown): { rows: OutlineSection[]; custom: boolean } {
  if (Array.isArray(v) && v.length >= MIN_SECTIONS) { const rows = v.map((x) => ({ title: String(x?.title ?? ""), guidance: String(x?.guidance ?? "") })); if (outlineOk(rows)) return { rows, custom: true }; }
  return { rows: DEFAULT_OUTLINE.map((x) => ({ ...x })), custom: false };
}
export const moveRow = <T,>(rows: T[], from: number, to: number): T[] => { if (to < 0 || to >= rows.length || from === to) return rows; const n = rows.slice(); const [x] = n.splice(from, 1); n.splice(to, 0, x); return n; };

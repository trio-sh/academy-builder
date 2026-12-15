import { explain, type MeetingKind } from "./logic";

/** Quick polls in a meeting: the rules the screen and the tests share. The database enforces the same limits; this only decides what the screen offers and how results are shown. */
export const MAX_QUESTION = 200;
export const MAX_OPTION = 100;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;

export interface Poll {
  poll_id: string; meeting_id: string; seq: number; question: string; options: string[]; counts: number[]; voters: number;
  multiple: boolean; anonymous: boolean; status: "open" | "closed"; created_at: string; closed_at: string | null;
}

const asList = (v: unknown): unknown[] | null => { if (Array.isArray(v)) return v; if (typeof v === "string") { try { const j = JSON.parse(v); return Array.isArray(j) ? j : null; } catch { return null; } } return null; };

/** a poll row as the database or the realtime feed gives it (the lists may arrive as lists or as text); null if it is not usable */
export function normalisePoll(row: unknown): Poll | null {
  const r = row as Record<string, unknown> | null;
  if (!r || typeof r.poll_id !== "string" || typeof r.question !== "string") return null;
  const options = asList(r.options), counts = asList(r.counts);
  if (!options || !counts || options.length < MIN_OPTIONS || options.length > MAX_OPTIONS || counts.length !== options.length) return null;
  return {
    poll_id: r.poll_id, meeting_id: String(r.meeting_id ?? ""), seq: Number(r.seq) || 0, question: r.question, options: options.map(String), counts: counts.map((n) => Math.max(0, Number(n) || 0)),
    voters: Math.max(0, Number(r.voters) || 0), multiple: !!r.multiple, anonymous: !!r.anonymous, status: r.status === "closed" ? "closed" : "open", created_at: String(r.created_at ?? ""), closed_at: r.closed_at ? String(r.closed_at) : null,
  };
}

/**
 * The share of the people who voted that chose each option, in whole percent. A single choice poll adds up to exactly 100 (largest remainder), a poll that allows several choices cannot, so each option is
 * simply its own share of the people who voted. Nobody voted: all zero.
 */
export function percentages(counts: number[], voters: number, multiple: boolean): number[] {
  if (voters <= 0) return counts.map(() => 0);
  const raw = counts.map((n) => Math.min(100, (Math.max(0, n) * 100) / voters));
  if (multiple) return raw.map((x) => Math.round(x));
  const floor = raw.map(Math.floor); let left = 100 - floor.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) { if (left <= 0) break; if (raw[o.i] > 0) { floor[o.i] += 1; left -= 1; } }
  return floor;
}

/** the option numbers (1 based) with the most votes, when anyone voted */
export function leaders(counts: number[]): number[] { const top = Math.max(0, ...counts); return top === 0 ? [] : counts.flatMap((n, i) => (n === top ? [i + 1] : [])); }

/** a meeting with guests is anonymous unless the host says otherwise; the board, employer and mentor meetings are named (the host sees who voted what) */
export const defaultAnonymous = (kind: MeetingKind | null | undefined) => kind === "open";

/** the open poll first, then the closed ones, newest first */
export const orderPolls = (polls: Poll[]): Poll[] => [...polls].sort((a, b) => (a.status === b.status ? b.seq - a.seq : a.status === "open" ? -1 : 1));

export interface Draft { question: string; options: string[] }
const tidy = (s: string) => s.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
/** the host's form, checked before it is sent: empty option boxes are dropped; returns the cleaned words, or the sentence that says what to fix */
export function checkDraft(d: Draft): { ok: true; question: string; options: string[] } | { ok: false; error: string } {
  const question = tidy(d.question);
  if (!question) return { ok: false, error: "Write the question." };
  if (question.length > MAX_QUESTION) return { ok: false, error: `The question can be up to ${MAX_QUESTION} characters.` };
  const options = d.options.map(tidy).filter(Boolean);
  if (options.length < MIN_OPTIONS) return { ok: false, error: `Give at least ${MIN_OPTIONS} options.` };
  if (options.length > MAX_OPTIONS) return { ok: false, error: `A poll can have up to ${MAX_OPTIONS} options.` };
  if (options.some((o) => o.length > MAX_OPTION)) return { ok: false, error: `An option can be up to ${MAX_OPTION} characters.` };
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return { ok: false, error: "Each option must be different." };
  return { ok: true, question, options };
}

/** what to tell a person when the database refuses */
export function explainPoll(message: string): string {
  const code = /MEETING_[A-Z_]+/.exec(message)?.[0];
  const words: Record<string, string> = {
    MEETING_POLL_QUESTION_INVALID: `The question must be 1 to ${MAX_QUESTION} characters.`,
    MEETING_POLL_OPTIONS_INVALID: `A poll needs ${MIN_OPTIONS} to ${MAX_OPTIONS} different options of up to ${MAX_OPTION} characters.`,
    MEETING_POLL_ALREADY_OPEN: "A poll is already open. Close it before starting another.",
    MEETING_POLL_TOO_MANY: "This meeting has had as many polls as it can have.",
    MEETING_POLL_CLOSED: "The host has closed this poll, so votes are final.",
    MEETING_POLL_CHOICE_INVALID: "Choose one option (or, where the poll allows it, several different ones).",
    MEETING_POLL_TOO_MANY_CHANGES: "You have changed your vote as many times as you can in this poll.",
    MEETING_POLL_ANONYMOUS: "This poll is anonymous, so nobody can see who voted for what.",
  };
  return (code && words[code]) || explain(message);
}

/** words for who can see what, shown on the poll itself */
export const PRIVACY_NOTE = (anonymous: boolean) => (anonymous ? "Anonymous: nobody, the host included, can see who voted for what." : "Named: the host can see who voted for what. Everyone else sees only the counts.");

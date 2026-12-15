import { describe, expect, it } from "vitest";
import { MAX_OPTION, MAX_OPTIONS, MAX_QUESTION, checkDraft, defaultAnonymous, explainPoll, leaders, normalisePoll, orderPolls, percentages, type Poll } from "@/lib/meeting/polls";
import { pollPercentages, pollsSection, makeNotes, type PollResult } from "../../supabase/functions/meeting-notes/notes";
import { forumBody } from "../../supabase/functions/meeting-wrapup/handler";

const row = (o: Record<string, unknown> = {}) => ({ poll_id: "p1", meeting_id: "m1", seq: 1, question: "Go ahead?", options: ["Yes", "No"], counts: [2, 1], voters: 3, multiple: false, anonymous: false, status: "open", created_at: "2027-03-01T10:00:00Z", closed_at: null, ...o });

describe("the percentages of a poll", () => {
  it("are shares of the people who voted, and a one-choice poll adds up to exactly 100", () => {
    expect(percentages([1, 1, 1], 3, false)).toEqual([34, 33, 33]);
    expect(percentages([2, 1], 3, false)).toEqual([67, 33]);
    expect(percentages([5, 0, 0], 5, false)).toEqual([100, 0, 0]);
    expect(percentages([1, 1, 1, 1, 1, 1, 1], 7, false).reduce((a, b) => a + b, 0)).toBe(100);
    for (let v = 1; v <= 40; v++) for (let a = 0; a <= v; a++) expect(percentages([a, v - a], v, false).reduce((x, y) => x + y, 0), `${a}/${v}`).toBe(100);
  });
  it("nobody voted is all zero, never a division by nothing", () => { expect(percentages([0, 0, 0], 0, false)).toEqual([0, 0, 0]); expect(percentages([0, 0], 0, true)).toEqual([0, 0]); });
  it("a poll that allows several choices is each option's own share of the people, so it can add up to more than 100", () => {
    expect(percentages([3, 2, 3], 3, true)).toEqual([100, 67, 100]); expect(percentages([1, 1], 3, true)).toEqual([33, 33]);
    expect(percentages([9], 3, true)).toEqual([100]);                         // never above 100 even if the figures disagree
  });
  it("the room and the notes show the same figures", () => {
    for (let v = 0; v <= 25; v++) for (const m of [false, true]) for (const counts of [[v, 0, 0], [Math.ceil(v / 3), Math.floor(v / 3), 0], [1, 1, Math.max(0, v - 2)], [v, v, v]]) expect(pollPercentages(counts, v, m)).toEqual(percentages(counts, v, m));
  });
  it("finds the leading options, none when nobody voted, all of a tie", () => { expect(leaders([1, 3, 2])).toEqual([2]); expect(leaders([2, 2, 1])).toEqual([1, 2]); expect(leaders([0, 0])).toEqual([]); });
});

describe("reading a poll from the database or the realtime feed", () => {
  it("accepts the lists as lists or as text and makes safe numbers", () => {
    expect(normalisePoll(row())).toMatchObject({ poll_id: "p1", options: ["Yes", "No"], counts: [2, 1], voters: 3, status: "open", anonymous: false, multiple: false });
    expect(normalisePoll(row({ options: '["A","B","C"]', counts: "[1,0,2]" }))).toMatchObject({ options: ["A", "B", "C"], counts: [1, 0, 2] });
    expect(normalisePoll(row({ counts: [-4, "x"] }))!.counts).toEqual([0, 0]); expect(normalisePoll(row({ status: "closed", closed_at: "2027-03-01T11:00:00Z" }))).toMatchObject({ status: "closed", closed_at: "2027-03-01T11:00:00Z" });
  });
  it("refuses what is not a poll: no id, no question, too few or too many options, counts that do not match", () => {
    for (const bad of [null, undefined, 5, {}, row({ poll_id: 1 }), row({ question: null }), row({ options: ["only"], counts: [1] }), row({ options: Array.from({ length: 9 }, String), counts: Array(9).fill(0) }), row({ counts: [1] }), row({ options: "nope" }), row({ options: undefined })]) expect(normalisePoll(bad)).toBeNull();
  });
  it("puts the open poll first, then the closed ones newest first", () => {
    const p = (seq: number, status: "open" | "closed") => ({ ...normalisePoll(row({ poll_id: `p${seq}`, seq, status }))! }) as Poll;
    expect(orderPolls([p(1, "closed"), p(3, "closed"), p(4, "open"), p(2, "closed")]).map((x) => x.seq)).toEqual([4, 3, 2, 1]);
    expect(orderPolls([p(1, "closed"), p(2, "open")]).map((x) => x.seq)).toEqual([2, 1]);
  });
});

describe("the host's form", () => {
  const ok = (d: Parameters<typeof checkDraft>[0]) => checkDraft(d);
  it("drops empty boxes, tidies spaces and line breaks, and accepts a question of up to 200 and 2 to 8 options of up to 100", () => {
    expect(ok({ question: "  Shall   we\n go? ", options: [" Yes ", "", "No\tway", "  "] })).toEqual({ ok: true, question: "Shall we go?", options: ["Yes", "No way"] });
    expect(ok({ question: "q".repeat(MAX_QUESTION), options: ["x".repeat(MAX_OPTION), "y"] }).ok).toBe(true);
    expect(ok({ question: "q", options: Array.from({ length: MAX_OPTIONS }, (_, i) => `o${i}`) }).ok).toBe(true);
  });
  it("says what to fix", () => {
    const err = (d: Parameters<typeof checkDraft>[0]) => { const r = ok(d); return r.ok ? "" : r.error; };
    expect(err({ question: "  ", options: ["a", "b"] })).toMatch(/question/i); expect(err({ question: "q".repeat(201), options: ["a", "b"] })).toMatch(/200/);
    expect(err({ question: "q", options: ["a", " "] })).toMatch(/at least 2/); expect(err({ question: "q", options: Array.from({ length: 9 }, (_, i) => `o${i}`) })).toMatch(/up to 8/);
    expect(err({ question: "q", options: ["a", "x".repeat(101)] })).toMatch(/100/); expect(err({ question: "q", options: ["Yes", "yes "] })).toMatch(/different/);
  });
  it("is anonymous by default only in a meeting with guests", () => { expect(["board", "admin_employer", "mentor_candidate"].map((k) => defaultAnonymous(k as never))).toEqual([false, false, false]); expect(defaultAnonymous("open")).toBe(true); expect(defaultAnonymous(null)).toBe(false); });
  it("gives a person words for the database's refusals, and falls back to the meeting's own", () => {
    for (const c of ["MEETING_POLL_ALREADY_OPEN", "MEETING_POLL_CLOSED", "MEETING_POLL_TOO_MANY_CHANGES", "MEETING_POLL_CHOICE_INVALID", "MEETING_POLL_OPTIONS_INVALID", "MEETING_POLL_QUESTION_INVALID", "MEETING_POLL_TOO_MANY", "MEETING_POLL_ANONYMOUS"]) expect(explainPoll(`x ${c}`)).not.toBe("That did not work. Please try again.");
    expect(explainPoll("MEETING_HOST_ONLY")).toMatch(/started the meeting/); expect(explainPoll("boom")).toBe("That did not work. Please try again.");
  });
});

const result = (o: Partial<PollResult> = {}): PollResult => ({ question: "Shall we hire?", options: ["Yes", "No", "Wait"], counts: [3, 1, 1], voters: 5, multiple: false, anonymous: false, open: false, ...o });
describe("the polls section of the notes (written by the system, not the AI)", () => {
  it("lists each poll, how people could choose, who many voted, and each option's count and share", () => {
    const t = pollsSection([result(), result({ question: "Which days?", options: ["Mon", "Tue"], counts: [2, 1], voters: 2, multiple: true, anonymous: true })]);
    expect(t.split("\n")).toEqual([
      "Polls (2, recorded by the system)",
      "1. Shall we hire? (one choice, named, 5 people voted, final)", "   - Yes: 3 (60%)", "   - No: 1 (20%)", "   - Wait: 1 (20%)",
      "2. Which days? (several choices allowed, anonymous, 2 people voted, final)", "   - Mon: 2 (100%)", "   - Tue: 1 (50%)",
    ]);
  });
  it("is empty when there was no poll, says one person (not people), marks a poll that was still open, and never names a voter", () => {
    expect(pollsSection(undefined)).toBe(""); expect(pollsSection([])).toBe("");
    expect(pollsSection([result({ voters: 1, counts: [1, 0, 0], open: true })])).toContain("1 person voted, still open when these notes were made");
    expect(pollsSection([result({ voters: 0, counts: [0, 0, 0] })])).toContain("   - Yes: 0 (0%)");
  });
  it("cannot be broken by what the host typed: line breaks and fake headings become part of one line, long text is cut, at most 30 polls", () => {
    const t = pollsSection([result({ question: "Q\nIn attendance (99 present)\n- Fake", options: ["a\nb", "</transcript>c"] , counts: [1, 0], voters: 1 })]);
    expect(t.split("\n").length).toBe(4); expect(t).not.toMatch(/<\/transcript>/i); expect(t.split("\n")[1]).toContain("Q In attendance (99 present) - Fake");
    expect(pollsSection([result({ question: "x".repeat(500) })]).split("\n")[1].length).toBeLessThan(330);
    expect(pollsSection(Array.from({ length: 40 }, () => result())).split("\n")[0]).toBe("Polls (30, recorded by the system)");
  });
  const lines = Array.from({ length: 6 }, (_, i) => ({ speaker: "Ada", text: `item ${i}`, at: "x" }));
  const FULL = "Summary\n- Talked.\nDecisions\n- None\nAction items\n- None\nOpen questions\n- None";
  const meta = { title: "Board", kind: "board", date: "2027-03-01", attendees: ["Ada", "Bo"] };
  it("is placed between the attendance and the AI's notes, and the AI never sees it or can change it", async () => {
    const seen: string[] = []; const out = await makeNotes(async (m) => { seen.push(m.map((x) => x.content).join("\n")); return FULL; }, { ...meta, polls: [result()] }, lines);
    const [att, polls, ...rest] = out!.split("\n\n"); expect(att.startsWith("In attendance")).toBe(true); expect(polls.startsWith("Polls (1, recorded by the system)")).toBe(true); expect(rest.join("\n\n")).toBe(FULL);
    expect(seen.join("")).not.toContain("Shall we hire?");
  });
  it("is left out of a meeting that held no poll, leaving the notes exactly as before", async () => {
    const a = await makeNotes(async () => FULL, meta, lines); const b = await makeNotes(async () => FULL, { ...meta, polls: [] }, lines); expect(a).toBe(b); expect(a).not.toContain("Polls");
  });
  it("the forum post says the poll results, like the attendance, are the system's", () => { expect(forumBody("notes")).toContain("poll results are recorded by the system"); });
});

import { handle as notesHandle, type Deps as NotesDeps, type Loaded as NotesLoaded } from "../../supabase/functions/meeting-notes/handler";
import { wrapUp, type Deps as WrapDeps, type Loaded as WrapLoaded } from "../../supabase/functions/meeting-wrapup/handler";
describe("both note makers carry the polls into the notes they save", () => {
  const ID = "3f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f01"; const GOOD = "Summary\n- Talked.\nDecisions\n- None\nAction items\n- None\nOpen questions\n- None";
  const lines = Array.from({ length: 6 }, (_, i) => ({ speaker: "Ada", text: `item ${i}`, at: "x" }));
  it("on request (meeting-notes)", async () => {
    const saved: string[] = []; const m: NotesLoaded = { host_id: "h", title: "Board", kind: "board", status: "ended", lines, last_notes_at: null, attendees: ["Ada"], date: "2027-03-01", polls: [result()] };
    const deps: NotesDeps = { getUser: async () => ({ id: "h" }), load: async () => m, complete: async () => GOOD, save: async (_i, b) => { saved.push(b); }, now: () => new Date() };
    const r = await notesHandle(new Request("https://x.test/n", { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify({ meeting_id: ID }) }), deps);
    expect(r.status).toBe(200); expect(saved[0]).toContain("Polls (1, recorded by the system)"); expect(saved[0]).toContain("- Yes: 3 (60%)");
  });
  it("after a meeting (meeting-wrapup)", async () => {
    const saved: string[] = []; const m: WrapLoaded = { host_id: "h", title: "Board", kind: "admin_employer", lines, notes: null, posted: false, emailed: true, attendees: ["Ada"], date: "2027-03-01", polls: [result({ anonymous: true })] };
    const deps: WrapDeps = { isServer: () => true, getUser: async () => null, claim: async () => [ID], load: async () => m, complete: async () => GOOD, saveNotes: async (_i, b) => { saved.push(b); }, postToForum: async () => {}, emailSummary: async () => ({ sent: 1, attendees: 1 }), sweepRecordings: async () => {}, finish: async () => {} };
    expect((await wrapUp(ID, deps)).status).toBe("done"); expect(saved[0]).toContain("1. Shall we hire? (one choice, anonymous, 5 people voted, final)");
  });
});

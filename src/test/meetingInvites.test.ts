import { describe, expect, it } from "vitest";
import { GUEST_KINDS, REOPEN_WINDOW_MS, parseGuestEmails } from "@/lib/meeting/invites";
import { DEFAULT_OUTLINE, moveRow, outlineFromDb, outlineOk, outlinePayload, outlineProblems } from "@/lib/meeting/outline";
import { DEFAULT_SECTIONS } from "../../supabase/functions/meeting-notes/notes";
import { describeMail } from "@/lib/meeting/email";
import { explain } from "@/lib/meeting/logic";
import { guestLeaveEmail } from "@/lib/meeting/guest";

describe("parseGuestEmails", () => {
  it("accepts commas, new lines and Name <address>, lower-cases and removes repeats", () => {
    const r = parseGuestEmails("Ada <Ada@Example.com>, bob@x.org\nada@example.com; ", []);
    expect(r.added).toEqual([{ email: "ada@example.com", name: "Ada" }, { email: "bob@x.org" }]);
    expect(r.rejected).toEqual([]);
  });
  it("rejects things that are not addresses and skips ones already added", () => {
    const r = parseGuestEmails("nope, a@b, c@d.com", [{ email: "c@d.com" }]);
    expect(r.rejected).toEqual(["nope", "a@b"]); expect(r.added).toEqual([]);
  });
  it("only meetings that are not one-to-one take guests; reopen lasts a day", () => {
    expect(GUEST_KINDS).toEqual(["open", "board", "admin_employer"]); expect(REOPEN_WINDOW_MS).toBe(86_400_000);
  });
});

describe("minutes outline", () => {
  it("the standard outline here is the one the server uses", () => { expect(DEFAULT_OUTLINE).toEqual(DEFAULT_SECTIONS); });
  it("accepts a good outline and writes it without empty guidance", () => {
    const rows = [{ title: "Agenda", guidance: "" }, { title: "Next steps", guidance: "who does what" }];
    expect(outlineOk(rows)).toBe(true); expect(outlinePayload(rows)).toEqual([{ title: "Agenda" }, { title: "Next steps", guidance: "who does what" }]);
  });
  it("names each problem", () => {
    expect(outlineProblems([{ title: "A", guidance: "" }]).overall).toMatch(/2 to 12/);
    const p = outlineProblems([{ title: "", guidance: "" }, { title: "Polls", guidance: "" }, { title: "x", guidance: "a<b" }, { title: "X", guidance: "" }, { title: "y".repeat(61), guidance: "" }, { title: "z", guidance: "g".repeat(201) }]).rows;
    expect(Object.keys(p).map(Number)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it("falls back to the standard outline for nothing or junk, and moves rows", () => {
    expect(outlineFromDb(null).custom).toBe(false); expect(outlineFromDb([{ title: "only" }]).custom).toBe(false);
    expect(outlineFromDb([{ title: "A" }, { title: "B", guidance: "g" }])).toEqual({ rows: [{ title: "A", guidance: "" }, { title: "B", guidance: "g" }], custom: true });
    expect(moveRow([1, 2, 3], 0, 2)).toEqual([2, 3, 1]); expect(moveRow([1, 2], 0, -1)).toEqual([1, 2]);
  });
});

describe("words for the screens", () => {
  it("says the host's own copy was sent", () => { expect(describeMail(200, { sent: 3, host_copy: true }).message).toContain("copy of the link is in your own inbox"); });
  it("names the personal invitation", () => { expect(describeMail(200, { sent: 1 }, false, "meeting_guest_invite").message).toBe("1 invitation sent."); });
  it("explains reopen and invite errors", () => {
    expect(explain("MEETING_TOO_OLD_TO_REOPEN")).toMatch(/within a day/); expect(explain("MEETING_INVITE_EMAIL_INVALID")).toMatch(/not valid/); expect(explain("MINUTES_SECTIONS_INVALID")).toMatch(/2 to 12/);
  });
  it("a guest's optional address: empty is fine, bad is refused without calling, good is saved", async () => {
    const calls: unknown[] = []; const ok = { rpc: async (f: string, a: unknown) => { calls.push([f, a]); return { error: null }; } } as never;
    expect(await guestLeaveEmail(ok, "m", "")).toBe(true); expect(await guestLeaveEmail(ok, "m", "bad")).toBe(false); expect(calls).toEqual([]);
    expect(await guestLeaveEmail(ok, "m", " a@b.co ")).toBe(true); expect(calls).toEqual([["meeting_guest_set_email", { p_meeting: "m", p_email: "a@b.co" }]]);
    expect(await guestLeaveEmail({ rpc: async () => ({ error: { message: "x" } }) } as never, "m", "a@b.co")).toBe(false);
  });
});

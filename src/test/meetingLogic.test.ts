import { describe, it, expect } from "vitest";
import { kindsFor, isPolite, peersFromPresence, displayName, initials, meetingLink, MEETING_ID, explain, KIND_LABEL } from "@/lib/meeting/logic";

const meta = (userId: string, over = {}) => ({ userId, sid: `s-${userId}`, name: userId.toUpperCase(), muted: false, cameraOff: false, sharing: false, joinedAt: 1, ...over });

describe("who may start what (what the screen offers; the database decides)", () => {
  it("offers each role its own kinds", () => {
    expect(kindsFor("admin")).toEqual(["board", "admin_employer", "open"]);
    expect(kindsFor("mentor")).toEqual(["mentor_candidate"]); expect(kindsFor("candidate")).toEqual(["mentor_candidate"]);
    for (const r of ["employer", "school_admin", null, undefined, "x"]) expect(kindsFor(r as string)).toEqual([]);
    // a board member who is not an administrator gets the board meeting and nothing else of the administrator's
    expect(kindsFor("employer", true)).toEqual(["board"]); expect(kindsFor("candidate", true)).toEqual(["board", "mentor_candidate"]); expect(kindsFor("admin", true)).toEqual(["board", "admin_employer", "open"]);
  });
  it("has a label for every kind", () => { for (const k of ["board", "mentor_candidate", "admin_employer", "open"] as const) expect(KIND_LABEL[k]).toBeTruthy(); });
});

describe("perfect negotiation: exactly one of two people is polite", () => {
  it("is decided the same way from both sides", () => {
    for (const [a, b] of [["a", "b"], ["0f", "ff"], ["same-prefix-1", "same-prefix-2"]]) expect(isPolite(a, b)).not.toBe(isPolite(b, a));
  });
  it("is never both and never neither", () => { expect(isPolite("x", "x")).toBe(false); });
});

describe("peersFromPresence", () => {
  it("lists the other people, in the order they joined, never me", () => {
    const s = { me: [meta("me")], b: [meta("b", { joinedAt: 5 })], a: [meta("a", { joinedAt: 2 })], c: [meta("c", { joinedAt: 2 })] };
    expect(peersFromPresence(s, "me").map((p) => p.userId)).toEqual(["a", "c", "b"]);
  });
  it("uses a person's newest entry (they may have several tabs or a refresh), whatever order the channel lists them in", () => {
    const s = { b: [meta("b", { muted: false, joinedAt: 1 }), meta("b", { muted: true, joinedAt: 2 })] };
    expect(peersFromPresence(s, "me")[0].muted).toBe(true);
    const reversed = { b: [meta("b", { muted: true, joinedAt: 2 }), meta("b", { muted: false, joinedAt: 1 })] };
    expect(peersFromPresence(reversed, "me")[0].muted).toBe(true);
  });
  it("ignores an entry that claims to be someone else, or has no person, or is not a list", () => {
    const s = { b: [meta("c")], d: [{ name: "no id" }], e: "oops" as unknown as unknown[], f: [] };
    expect(peersFromPresence(s, "me")).toEqual([]);
    expect(peersFromPresence({ me: [meta("me")], x: [meta("me")] }, "me")).toEqual([]);
  });
  it("carries each person's join id, so a rejoin can be told from the old connection", () => {
    expect(peersFromPresence({ b: [meta("b", { sid: "first" })] }, "me")[0].sid).toBe("first");
    expect(peersFromPresence({ b: [{ userId: "b", name: "B" }] as unknown[] }, "me")[0].sid).toBe("");
    expect(peersFromPresence({ b: [meta("b", { sid: "x".repeat(200) })] }, "me")[0].sid.length).toBe(40);
  });
  it("keeps names short and flags to true or false", () => {
    const p = peersFromPresence({ b: [{ userId: "b", name: "n".repeat(500), muted: 1, cameraOff: "", sharing: null, joinedAt: "7" }] as unknown[] }, "me")[0];
    expect(p.name.length).toBe(80); expect([p.muted, p.cameraOff, p.sharing]).toEqual([true, false, false]); expect(p.joinedAt).toBe(7);
  });
});

describe("names, links and messages", () => {
  it("names a person from their profile, falling back to the start of their email", () => {
    expect(displayName({ first_name: "Kenedy", last_name: "Tarshi" })).toBe("Kenedy Tarshi");
    expect(displayName({ first_name: "Ada", last_name: "" })).toBe("Ada");
    expect(displayName({ email: "ada.l@x.org" })).toBe("ada.l"); expect(displayName(null)).toBe("Guest");
    expect(initials("Kenedy Tarshi")).toBe("KT"); expect(initials("")).toBe("?");
  });
  it("makes a join link, and recognises a meeting id", () => {
    const id = "3f2a1c9e-1b2d-4c3e-8f4a-5b6c7d8e9f01";
    expect(meetingLink("https://the3rdacademy.com/", id)).toBe(`https://the3rdacademy.com/meet/${id}`);
    expect(MEETING_ID.test(id)).toBe(true); expect(MEETING_ID.test("x")).toBe(false); expect(MEETING_ID.test(id + "z")).toBe(false);
  });
  it("turns the database's refusals into words a person can act on", () => {
    expect(explain("MEETING_TOO_MANY_PEOPLE")).toMatch(/eleven others/);
    expect(explain("error: MEETING_INVITEE_NOT_ALLOWED (detail)")).toMatch(/cannot be invited/);
    expect(explain("some other failure")).toMatch(/try again/);
    for (const [code, words] of [["MEETING_NOT_STARTED_YET", /15 minutes before/], ["MEETING_LOCKED", /locked/], ["MEETING_ENTRY_REFUSED", /not let you/], ["MEETING_ENTRY_CLOSED", /over/], ["MEETING_START_IN_THE_PAST", /passed/], ["MEETING_TOO_MANY_OCCURRENCES", /26/]] as const)
      expect(explain(`error ${code}`)).toMatch(words);
  });
});

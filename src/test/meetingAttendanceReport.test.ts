import { describe, expect, it } from "vitest";
import { byMeeting, byPerson, csvCell, toCsv, type AttRow } from "@/lib/meeting/attendance";

const r = (o: Partial<AttRow>): AttRow => ({ meeting_id: "m1", meeting_title: "Board", meeting_kind: "board", held_at: "2027-03-01T10:00:00Z", person_id: "p1", display_name: "Ada", is_guest: false, member_role: "guest", first_joined_at: "2027-03-01T10:02:00Z", left_at: "2027-03-01T10:47:00Z", minutes: 45, ...o });
const rows = [r({}), r({ person_id: "p2", display_name: "Bo", minutes: 30 }), r({ meeting_id: "m2", meeting_title: "Later", held_at: "2027-04-01T10:00:00Z", minutes: 20 }), r({ meeting_id: "m2", held_at: "2027-04-01T10:00:00Z", person_id: "g1", display_name: "Gail", is_guest: true, minutes: 10 })];

describe("the attendance report", () => {
  it("groups by meeting, newest first, with everyone who was in each", () => {
    const g = byMeeting(rows); expect(g.map((x) => x.title)).toEqual(["Later", "Board"]); expect(g[0].people.map((p) => p.display_name)).toEqual(["Ada", "Gail"]); expect(g[1].people).toHaveLength(2);
  });
  it("totals by person: meetings attended and minutes, most meetings first, a guest marked", () => {
    const t = byPerson(rows); expect(t[0]).toMatchObject({ person_id: "p1", meetings: 2, minutes: 65 }); expect(t.find((x) => x.person_id === "g1")).toMatchObject({ is_guest: true, meetings: 1, minutes: 10 });
    expect(t.map((x) => x.name)).toEqual(["Ada", "Bo", "Gail"]); expect(byPerson([])).toEqual([]);
  });
  it("the spreadsheet has a header and a line per person per meeting, with the facts in it", () => {
    const lines = toCsv(rows).trimEnd().split("\r\n"); expect(lines).toHaveLength(5); expect(lines[0]).toBe("Meeting,Kind,Date (UTC),Person,Role,Account,Came in (UTC),Last seen or left (UTC),Minutes");
    expect(lines[1]).toBe("Board,board,2027-03-01,Ada,attendee,account,2027-03-01 10:02:00,2027-03-01 10:47:00,45"); expect(lines[4]).toBe('Board,board,2027-04-01,Gail,attendee,"guest, no account",2027-03-01 10:02:00,2027-03-01 10:47:00,10');
  });
  it("a cell cannot run as a formula or break the layout", () => {
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe("\"'=HYPERLINK(\"\"http://x\"\",\"\"y\"\")\""); for (const bad of ["+1", "-1", "@SUM(A1)"]) expect(csvCell(bad).startsWith("'")).toBe(true);
    expect(csvCell("a,b")).toBe('"a,b"'); expect(csvCell('say "hi"')).toBe('"say ""hi"""'); expect(csvCell("line\nbreak")).toBe("line break"); expect(csvCell(null)).toBe(""); expect(csvCell(45)).toBe("45");
    expect(toCsv([r({ display_name: "=cmd|' /C calc'!A0" })]).split("\r\n")[1]).toContain("'=cmd");
  });
});

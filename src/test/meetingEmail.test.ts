import { describe, it, expect } from "vitest";
import { describeMail } from "@/lib/meeting/email";
import { explain } from "@/lib/meeting/logic";

describe("what the person is told about an email", () => {
  it("counts what was sent, what failed and who had no address", () => {
    expect(describeMail(200, { sent: 3, failed: [], skipped: 0 })).toEqual({ ok: true, message: "3 invitations sent." });
    expect(describeMail(200, { sent: 1, failed: [], skipped: 0 }).message).toBe("1 invitation sent.");
    expect(describeMail(200, { sent: 1, failed: [], skipped: 0 }, true).message).toBe("1 reminder sent.");
    const m = describeMail(200, { sent: 2, failed: ["Ada"], skipped: 1 });
    expect(m.ok).toBe(false); expect(m.message).toBe("2 invitations sent; could not reach Ada; 1 without a usable address.");
  });
  it("says so when nobody could be emailed", () => {
    expect(describeMail(200, { sent: 0, failed: [], skipped: 2 }).message).toMatch(/Nobody was emailed/);
    expect(describeMail(200, { sent: 0, failed: [], skipped: 0 }).message).toMatch(/nobody to email/);
  });
  it("turns every refusal into words, and never shows a server message", () => {
    for (const [s, re] of [[401, /Sign in/], [404, /person who started/], [409, /ended/], [429, /Too many/], [502, /could not be sent/], [500, /could not be sent/]] as const) expect(describeMail(s, { error: "smtp 535 secret" }).message).toMatch(re);
    expect(describeMail(502, { detail: "535 password" }).message).not.toMatch(/535|password/);
  });
  it("a meeting may have up to eleven others", () => { expect(explain("MEETING_TOO_MANY_PEOPLE")).toMatch(/eleven/); });
});

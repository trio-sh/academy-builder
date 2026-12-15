import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const rpc = vi.fn(); const mail = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("@/lib/meeting/email", () => ({ sendMeetingEmail: (...a: unknown[]) => mail(...a) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { ScheduleSessionButton } from "@/components/meeting/ScheduleSessionButton";

const open = (props: Partial<{ candidateUserId: string | undefined; disabled: boolean }> = {}) => {
  render(<MemoryRouter><ScheduleSessionButton candidateUserId={"candidateUserId" in props ? props.candidateUserId : "cand-1"} candidateName="Ada Lovelace" disabled={props.disabled} /></MemoryRouter>);
  fireEvent.click(screen.getByTestId("schedule-session"));
};
const future = () => { const d = new Date(Date.now() + 3 * 86400000); return d.toISOString().slice(0, 10); };

beforeEach(() => { cleanup(); rpc.mockReset(); mail.mockReset(); mail.mockResolvedValue({ ok: true, message: "Invitation sent" }); rpc.mockResolvedValue({ data: "meeting-1", error: null }); });

describe("the mentor's Schedule a session button", () => {
  it("is switched off when the assignment is not active or the candidate has no account", () => {
    render(<MemoryRouter><ScheduleSessionButton candidateUserId="c" candidateName="A" disabled /></MemoryRouter>); expect(screen.getByTestId("schedule-session")).toBeDisabled(); cleanup();
    render(<MemoryRouter><ScheduleSessionButton candidateUserId={undefined} candidateName="A" /></MemoryRouter>); expect(screen.getByTestId("schedule-session")).toBeDisabled();
  });
  it("opens a form with the candidate's name and a sensible title", () => {
    open(); expect(screen.getByTestId("schedule-dialog")).toHaveTextContent("Ada Lovelace"); expect((screen.getByTestId("ss-title") as HTMLInputElement).value).toBe("Session with Ada Lovelace");
  });
  it("needs a date, and refuses a time that has passed, without calling the database", async () => {
    open(); fireEvent.click(screen.getByTestId("ss-submit")); expect(await screen.findByTestId("ss-error")).toHaveTextContent("Choose the date");
    fireEvent.change(screen.getByTestId("ss-date"), { target: { value: "2020-01-01" } }); fireEvent.click(screen.getByTestId("ss-submit"));
    await waitFor(() => expect(screen.getByTestId("ss-error")).toHaveTextContent("already passed")); expect(rpc).not.toHaveBeenCalled();
  });
  it("creates a one to one mentor and candidate meeting for exactly that candidate, at the chosen time, and emails the invitation", async () => {
    open(); fireEvent.change(screen.getByTestId("ss-date"), { target: { value: future() } }); fireEvent.change(screen.getByTestId("ss-time"), { target: { value: "14:30" } });
    fireEvent.click(screen.getByTestId("ss-submit"));
    expect(await screen.findByTestId("ss-done")).toHaveTextContent("Session scheduled");
    expect(rpc).toHaveBeenCalledTimes(1); const [fn, args] = rpc.mock.calls[0] as [string, Record<string, any>];
    expect(fn).toBe("meeting_create"); expect(args.p_kind).toBe("mentor_candidate"); expect(args.p_invitees).toEqual(["cand-1"]); expect(args.p_title).toBe("Session with Ada Lovelace");
    expect(args.p_starts).toHaveLength(1); expect(new Date(args.p_starts[0]).getTime()).toBeGreaterThan(Date.now()); expect(args.p_duration).toBe(45); expect(args.p_recurrence).toBe("none");
    expect(mail).toHaveBeenCalledWith("meeting-1");
  });
  it("does not email when the box is cleared, and repeats weekly when asked", async () => {
    open(); fireEvent.change(screen.getByTestId("ss-date"), { target: { value: future() } }); fireEvent.change(screen.getByTestId("ss-repeat"), { target: { value: "weekly" } });
    fireEvent.click(screen.getByLabelText("Email them the invitation")); fireEvent.click(screen.getByTestId("ss-submit"));
    expect(await screen.findByTestId("ss-done")).toHaveTextContent("4 sessions"); const args = rpc.mock.calls[0][1] as Record<string, any>;
    expect(args.p_starts).toHaveLength(4); expect(args.p_recurrence).toBe("weekly"); expect(mail).not.toHaveBeenCalled();
    const gaps = args.p_starts.slice(1).map((s: string, i: number) => new Date(s).getTime() - new Date(args.p_starts[i]).getTime()); for (const g of gaps) expect(Math.abs(g - 7 * 86400000)).toBeLessThanOrEqual(3600000);   // a week, give or take a clock change
  });
  it("shows the database's reason in plain words when it refuses", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "MEETING_INVITEE_NOT_ALLOWED" } });
    open(); fireEvent.change(screen.getByTestId("ss-date"), { target: { value: future() } }); fireEvent.click(screen.getByTestId("ss-submit"));
    expect(await screen.findByTestId("ss-error")).toHaveTextContent("cannot be invited"); expect(mail).not.toHaveBeenCalled(); expect(screen.queryByTestId("ss-done")).toBeNull();
  });
  it("start now makes a meeting with no times set", async () => {
    const assign = vi.fn(); Object.defineProperty(window, "location", { value: { ...window.location, assign }, writable: true });
    open(); fireEvent.click(screen.getByTestId("ss-now")); fireEvent.click(screen.getByTestId("ss-submit"));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/meet/meeting-1")); const args = rpc.mock.calls[0][1] as Record<string, unknown>; expect(args.p_starts).toBeUndefined(); expect(args.p_kind).toBe("mentor_candidate");
  });
});

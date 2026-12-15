import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

const rpc = vi.fn();
vi.mock("@/components/meeting/MeetingClientContext", () => ({ useMeetingClient: () => ({ db: { rpc: (...a: unknown[]) => rpc(...a) } }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { BreakoutBanner, BreakoutPanel } from "@/components/meeting/BreakoutControls";
import type { BreakoutState } from "@/components/meeting/useBreakouts";

const state = (o: Partial<BreakoutState> = {}): BreakoutState => ({ open: true, names: ["Room 1", "Room 2"], allowChoice: false, endsAt: null, round: 1, assignments: new Map(), loaded: true, ...o });
const people = [{ user_id: "host", name: "Hana Host" }, { user_id: "p1", name: "Ada" }, { user_id: "p2", name: "Bo" }, { user_id: "p3", name: "Cy" }];
beforeEach(() => { cleanup(); rpc.mockReset(); rpc.mockResolvedValue({ data: null, error: null }); });

describe("the banner everyone sees", () => {
  it("shows nothing while the rooms are closed", () => { render(<BreakoutBanner meetingId="m" me="p1" state={state({ open: false })} />); expect(screen.queryByTestId("breakout-banner")).toBeNull(); });
  it("says which room I am in, or the main room, and the time left when there is a limit", () => {
    const { rerender } = render(<BreakoutBanner meetingId="m" me="p1" state={state({ assignments: new Map([["p1", 2]]), endsAt: Date.now() + 125_000 })} />);
    expect(screen.getByTestId("breakout-banner")).toHaveTextContent("Room 2"); expect(screen.getByTestId("breakout-banner").getAttribute("data-room")).toBe("2"); expect(screen.getByTestId("breakout-timer")).toHaveTextContent(/2:0\d left/);
    rerender(<BreakoutBanner meetingId="m" me="p9" state={state()} />); expect(screen.getByTestId("breakout-banner")).toHaveTextContent("Main room"); expect(screen.queryByTestId("breakout-timer")).toBeNull();
  });
  it("offers a choice of room only when the host allowed it, and asks the server for the room chosen (or the main room)", async () => {
    const { rerender } = render(<BreakoutBanner meetingId="m" me="p1" state={state()} />); expect(screen.queryByTestId("breakout-choose")).toBeNull();
    rerender(<BreakoutBanner meetingId="m" me="p1" state={state({ allowChoice: true })} />);
    fireEvent.change(screen.getByTestId("breakout-choose"), { target: { value: "2" } }); expect(rpc).toHaveBeenLastCalledWith("meeting_breakout_choose", { p_meeting: "m", p_room: 2 });
    fireEvent.change(screen.getByTestId("breakout-choose"), { target: { value: "" } }); expect(rpc).toHaveBeenLastCalledWith("meeting_breakout_choose", { p_meeting: "m", p_room: null });
  });
});

describe("the host's panel: opening the rooms", () => {
  const panel = (s = state({ open: false, names: [] })) => render(<BreakoutPanel meetingId="m" hostId="host" people={people} state={s} onClose={() => {}} />);
  it("opens rooms with a random even split of everyone but the host, and the names, limit and choice that were set", async () => {
    panel(); fireEvent.change(screen.getByTestId("bo-count"), { target: { value: "3" } }); fireEvent.change(screen.getByTestId("bo-name-1"), { target: { value: "Design" } }); fireEvent.change(screen.getByTestId("bo-minutes"), { target: { value: "15" } });
    fireEvent.click(screen.getByTestId("bo-start")); await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    const [fn, a] = rpc.mock.calls[0] as [string, any]; expect(fn).toBe("meeting_breakout_start"); expect(a).toMatchObject({ p_meeting: "m", p_names: ["Design", "Room 2", "Room 3"], p_minutes: 15, p_allow_choice: false });
    expect(Object.keys(a.p_assign).sort()).toEqual(["p1", "p2", "p3"]); expect(Object.values(a.p_assign).sort()).toEqual([1, 2, 3]);          // three people, three rooms: one each; the host is not assigned
  });
  it("with 'I will choose', sends exactly the assignments made (people left in the main room are not sent)", async () => {
    panel(); fireEvent.click(screen.getByTestId("bo-mode-manual")); fireEvent.change(screen.getByTestId("bo-assign-p1"), { target: { value: "2" } }); fireEvent.change(screen.getByTestId("bo-assign-p2"), { target: { value: "1" } });
    fireEvent.click(screen.getByTestId("bo-start")); await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1)); const a = (rpc.mock.calls[0] as [string, any])[1];
    expect(a.p_assign).toEqual({ p1: 2, p2: 1 }); expect(a.p_minutes).toBeNull(); expect(screen.queryByTestId("bo-assign-host")).toBeNull();
  });
  it("when people choose for themselves nobody is assigned in advance", async () => {
    panel(); fireEvent.click(screen.getByTestId("bo-choice")); fireEvent.click(screen.getByTestId("bo-start")); await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    const a = (rpc.mock.calls[0] as [string, any])[1]; expect(a.p_assign).toEqual({}); expect(a.p_allow_choice).toBe(true);
  });
  it("the time limit takes digits only, and a refusal from the server is shown in plain words", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "BREAKOUT_MINUTES_INVALID" } }); panel();
    fireEvent.change(screen.getByTestId("bo-minutes"), { target: { value: "1a2b" } }); expect((screen.getByTestId("bo-minutes") as HTMLInputElement).value).toBe("12");
    fireEvent.click(screen.getByTestId("bo-start")); expect(await screen.findByTestId("breakout-error")).toHaveTextContent("between 1 and 120");
  });
});

describe("the host's panel: while the rooms are open", () => {
  const open = (o: Partial<BreakoutState> = {}) => render(<BreakoutPanel meetingId="m" hostId="host" people={people} state={state({ assignments: new Map([["p1", 1], ["p2", 2]]), ...o })} onClose={() => {}} />);
  it("lists the main room and each room with who is in it", () => {
    open(); expect(within(screen.getByTestId("bo-room-0")).getByText("Hana Host (you)")).toBeInTheDocument(); expect(within(screen.getByTestId("bo-room-0")).getByText("Cy")).toBeInTheDocument();
    expect(within(screen.getByTestId("bo-room-1")).getByText("Ada")).toBeInTheDocument(); expect(within(screen.getByTestId("bo-room-2")).getByText("Bo")).toBeInTheDocument(); expect(screen.queryByTestId("bo-start")).toBeNull();
  });
  it("moves a person to another room or back to the main room, and the host can join a room", () => {
    open(); fireEvent.change(screen.getByTestId("bo-move-p3"), { target: { value: "2" } }); expect(rpc).toHaveBeenLastCalledWith("meeting_breakout_move", { p_meeting: "m", p_user: "p3", p_room: 2 });
    fireEvent.change(screen.getByTestId("bo-move-p1"), { target: { value: "0" } }); expect(rpc).toHaveBeenLastCalledWith("meeting_breakout_move", { p_meeting: "m", p_user: "p1", p_room: null });
    fireEvent.click(screen.getByTestId("bo-join-2")); expect(rpc).toHaveBeenLastCalledWith("meeting_breakout_move", { p_meeting: "m", p_user: "host", p_room: 2 });
  });
  it("closes all rooms only after the host confirms", async () => {
    open(); const confirm = vi.spyOn(window, "confirm"); confirm.mockReturnValueOnce(false); fireEvent.click(screen.getByTestId("bo-end")); await Promise.resolve(); expect(rpc).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true); fireEvent.click(screen.getByTestId("bo-end")); await waitFor(() => expect(rpc).toHaveBeenCalledWith("meeting_breakout_close", { p_meeting: "m" }));
  });
  it("shows the time left when there is a limit", () => { open({ endsAt: Date.now() + 61_000 }); expect(screen.getByTestId("bo-time")).toHaveTextContent(/1:0\d/); });
});

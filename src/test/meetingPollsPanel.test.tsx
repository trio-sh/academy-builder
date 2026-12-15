import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within, renderHook, act } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: null, profile: null }) }));
vi.mock("@/lib/meeting/session", () => ({ ensureRealtimeAuth: async () => {} }));
import { PollBar, PollsPanel } from "@/components/meeting/PollsPanel";
import { usePolls, type PollsState } from "@/components/meeting/usePolls";
import { MeetingClientProvider } from "@/components/meeting/MeetingClientContext";
import { normalisePoll, type Poll } from "@/lib/meeting/polls";

const mk = (o: Record<string, unknown> = {}): Poll => normalisePoll({ poll_id: "p1", meeting_id: "m1", seq: 1, question: "Go ahead?", options: ["Yes", "No", "Maybe"], counts: [2, 1, 0], voters: 3, multiple: false, anonymous: false, status: "open", created_at: "x", closed_at: null, ...o })!;
const state = (o: Partial<PollsState> = {}): PollsState => ({ polls: [], mine: new Map(), loaded: true, start: vi.fn(async () => null), vote: vi.fn(async () => null), close: vi.fn(async () => null), voters: vi.fn(async () => ({ rows: [], error: null })), ...o });
const panel = (s: PollsState, p: Partial<{ isHost: boolean; canVote: boolean; meetingOpen: boolean; kind: string }> = {}) => render(<PollsPanel state={s} isHost={!!p.isHost} kind={(p.kind ?? "board") as never} canVote={p.canVote ?? true} meetingOpen={p.meetingOpen ?? true} />);
beforeEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the poll in the room", () => {
  it("shows the question, a labelled group of choices and the counts with percentages in words", () => {
    panel(state({ polls: [mk()] }));
    const card = screen.getByTestId("poll-card"); expect(within(card).getByRole("group")).toBeInTheDocument(); expect(card).toHaveAttribute("aria-labelledby");
    expect(screen.getByTestId("poll-question-text")).toHaveTextContent("Go ahead?");
    expect(screen.getByTestId("poll-figure-1")).toHaveTextContent("2 votes, 67%"); expect(screen.getByTestId("poll-figure-2")).toHaveTextContent("1 vote, 33%"); expect(screen.getByTestId("poll-figure-3")).toHaveTextContent("0 votes, 0%");
    expect(screen.getByTestId("poll-summary")).toHaveTextContent("3 people have voted"); expect(screen.getByRole("radio", { name: "Yes" })).toBeInTheDocument();
    expect(screen.getByTestId("polls-panel")).toHaveAttribute("role", "region");
  });
  it("one choice uses radio buttons, several use checkboxes; Vote is off until something is chosen and sends the numbers", async () => {
    const s = state({ polls: [mk()] }); const { rerender } = panel(s);
    const send = screen.getByTestId("poll-submit"); expect(send).toBeDisabled(); fireEvent.click(screen.getByTestId("poll-choice-2")); expect(send).toBeEnabled(); fireEvent.click(screen.getByTestId("poll-choice-3")); expect(screen.getByTestId("poll-choice-2")).not.toBeChecked();
    fireEvent.click(send); await waitFor(() => expect(s.vote).toHaveBeenCalledWith("p1", [3]));
    const m = state({ polls: [mk({ multiple: true, poll_id: "p2" })] }); rerender(<PollsPanel state={m} isHost={false} kind="board" canVote meetingOpen />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3); fireEvent.click(screen.getByTestId("poll-choice-1")); fireEvent.click(screen.getByTestId("poll-choice-3")); fireEvent.click(screen.getByTestId("poll-submit")); await waitFor(() => expect(m.vote).toHaveBeenCalledWith("p2", [1, 3]));
    fireEvent.click(screen.getByTestId("poll-choice-1")); expect(screen.getByTestId("poll-choice-1")).not.toBeChecked();
  });
  it("a person who has voted sees their choice ticked and can change it; the button only works when it differs", () => {
    panel(state({ polls: [mk()], mine: new Map([["p1", [2]]]) }));
    expect(screen.getByTestId("poll-choice-2")).toBeChecked(); expect(screen.getByTestId("poll-voted")).toBeInTheDocument(); const b = screen.getByTestId("poll-submit"); expect(b).toHaveTextContent("Change my vote"); expect(b).toBeDisabled();
    fireEvent.click(screen.getByTestId("poll-choice-1")); expect(b).toBeEnabled();
  });
  it("shows the database's refusal beside the poll when a vote is not accepted", async () => {
    const s = state({ polls: [mk()], vote: vi.fn(async () => "MEETING_POLL_CLOSED") }); panel(s); fireEvent.click(screen.getByTestId("poll-choice-1")); fireEvent.click(screen.getByTestId("poll-submit"));
    expect(await screen.findByTestId("poll-vote-error")).toHaveTextContent("closed this poll");
  });
  it("a closed poll, someone not let in, or a meeting that has ended shows results only, no choices", () => {
    const { unmount } = panel(state({ polls: [mk({ status: "closed" })] })); expect(screen.queryByTestId("poll-submit")).toBeNull(); expect(screen.getByTestId("poll-status")).toHaveTextContent("Closed"); expect(screen.getByText("Closed polls")).toBeInTheDocument(); unmount();
    const b = panel(state({ polls: [mk()] }), { canVote: false }); expect(screen.queryByTestId("poll-submit")).toBeNull(); expect(screen.getByTestId("poll-result-1")).toBeInTheDocument(); b.unmount();
    panel(state({ polls: [mk()] }), { meetingOpen: false }); expect(screen.queryByTestId("poll-submit")).toBeNull();
  });
  it("a closed poll marks the leading option and keeps showing the person's own choice", () => {
    panel(state({ polls: [mk({ status: "closed" })], mine: new Map([["p1", [1]]]) })); expect(screen.getByTestId("poll-result-1")).toHaveTextContent("(your vote)"); expect(screen.getByTestId("poll-result-2")).not.toHaveTextContent("(your vote)");
  });
  it("says whether the poll is anonymous or named, in words", () => {
    const { unmount } = panel(state({ polls: [mk({ anonymous: true })] })); expect(screen.getByTestId("poll-summary")).toHaveTextContent("nobody, the host included, can see who voted for what"); unmount();
    panel(state({ polls: [mk()] })); expect(screen.getByTestId("poll-summary")).toHaveTextContent("the host can see who voted for what");
  });
});

describe("the host's side", () => {
  it("only the host sees Start a poll and Close; nobody else, and not after the meeting has ended or while one is open", () => {
    const { unmount } = panel(state(), { isHost: false }); expect(screen.queryByTestId("poll-start")).toBeNull(); expect(screen.getByTestId("polls-empty")).toHaveTextContent("no polls"); unmount();
    const a = panel(state({ polls: [mk()] }), { isHost: false }); expect(screen.queryByTestId("poll-close")).toBeNull(); expect(screen.queryByTestId("poll-voters-btn")).toBeNull(); a.unmount();
    const b = panel(state({ polls: [mk()] }), { isHost: true }); expect(screen.getByTestId("poll-close")).toBeInTheDocument(); expect(screen.queryByTestId("poll-start")).toBeNull(); b.unmount();
    panel(state(), { isHost: true, meetingOpen: false }); expect(screen.queryByTestId("poll-start")).toBeNull();
  });
  it("the form starts with two options, adds up to eight, removes down to two, and its anonymity box follows the kind of meeting", () => {
    const { unmount } = panel(state(), { isHost: true, kind: "board" }); fireEvent.click(screen.getByTestId("poll-start")); expect(screen.getByTestId("poll-anonymous")).not.toBeChecked(); expect(screen.getByText(/You will be able to see who voted for what/)).toBeInTheDocument();
    for (let i = 0; i < 10; i++) screen.queryByTestId("poll-add-option") && fireEvent.click(screen.getByTestId("poll-add-option")); expect(screen.getAllByLabelText(/^Option \d$/)).toHaveLength(8); expect(screen.queryByTestId("poll-add-option")).toBeNull();
    for (let i = 0; i < 10; i++) { const r = screen.queryAllByLabelText(/^Remove option/); if (r.length) fireEvent.click(r[0]); } expect(screen.getAllByLabelText(/^Option \d$/)).toHaveLength(2); unmount();
    panel(state(), { isHost: true, kind: "open" }); fireEvent.click(screen.getByTestId("poll-start")); expect(screen.getByTestId("poll-anonymous")).toBeChecked(); expect(screen.getByText(/Nobody, you included/)).toBeInTheDocument();
  });
  it("checks the words before sending, then sends the cleaned question, options and settings", async () => {
    const s = state(); panel(s, { isHost: true, kind: "board" }); fireEvent.click(screen.getByTestId("poll-start"));
    fireEvent.click(screen.getByTestId("poll-launch")); expect(screen.getByTestId("poll-error")).toHaveTextContent("Write the question"); expect(s.start).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("poll-question"), { target: { value: "  Lunch? " } }); fireEvent.change(screen.getByTestId("poll-option-1"), { target: { value: "Pizza" } }); fireEvent.click(screen.getByTestId("poll-launch")); expect(screen.getByTestId("poll-error")).toHaveTextContent("at least 2");
    fireEvent.change(screen.getByTestId("poll-option-2"), { target: { value: " Soup " } }); fireEvent.click(screen.getByTestId("poll-multiple")); fireEvent.click(screen.getByTestId("poll-anonymous")); fireEvent.click(screen.getByTestId("poll-launch"));
    await waitFor(() => expect(s.start).toHaveBeenCalledWith("Lunch?", ["Pizza", "Soup"], true, true));
  });
  it("shows the database's refusal and keeps the form when the poll cannot start", async () => {
    const s = state({ start: vi.fn(async () => "MEETING_POLL_ALREADY_OPEN") }); panel(s, { isHost: true }); fireEvent.click(screen.getByTestId("poll-start")); fireEvent.change(screen.getByTestId("poll-question"), { target: { value: "Q" } });
    fireEvent.change(screen.getByTestId("poll-option-1"), { target: { value: "a" } }); fireEvent.change(screen.getByTestId("poll-option-2"), { target: { value: "b" } }); fireEvent.click(screen.getByTestId("poll-launch"));
    expect(await screen.findByTestId("poll-error")).toHaveTextContent("already open"); expect(screen.getByTestId("poll-form")).toBeInTheDocument();
  });
  it("closing asks first, then closes; who voted is offered for a named poll only and lists names with choices", async () => {
    const s = state({ polls: [mk()], voters: vi.fn(async () => ({ rows: [{ voter_id: "u1", display_name: "Ada", choices: [1] }, { voter_id: "u2", display_name: "Bo", choices: [2, 3] }], error: null })) });
    panel(s, { isHost: true }); const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(screen.getByTestId("poll-close")); expect(s.close).not.toHaveBeenCalled(); fireEvent.click(screen.getByTestId("poll-close")); await waitFor(() => expect(s.close).toHaveBeenCalledWith("p1")); expect(ask).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId("poll-voters-btn")); const items = await screen.findAllByTestId("poll-voter"); expect(items.map((i) => i.textContent)).toEqual(["Ada: Yes", "Bo: No, Maybe"]);
    fireEvent.click(screen.getByTestId("poll-voters-btn")); expect(screen.queryByTestId("poll-voters")).toBeNull();
    cleanup(); panel(state({ polls: [mk({ anonymous: true })] }), { isHost: true }); expect(screen.queryByTestId("poll-voters-btn")).toBeNull();
  });
  it("a closed poll offers who voted to the host (named) but no Close button", () => { panel(state({ polls: [mk({ status: "closed" })] }), { isHost: true }); expect(screen.queryByTestId("poll-close")).toBeNull(); expect(screen.getByTestId("poll-voters-btn")).toBeInTheDocument(); });
});

describe("the bar that tells people a poll is open", () => {
  it("is a status line, not a dialog, with a way to the poll; it asks to vote or offers results; it is gone once the panel is open or the poll is closed", () => {
    const open = vi.fn(); const { rerender } = render(<PollBar poll={mk()} voted={false} panelOpen={false} onOpen={open} />);
    expect(screen.getByRole("status")).toHaveTextContent("Go ahead?"); expect(screen.queryByRole("dialog")).toBeNull(); fireEvent.click(screen.getByTestId("poll-bar-open")); expect(open).toHaveBeenCalled(); expect(screen.getByTestId("poll-bar-open")).toHaveTextContent("Vote now");
    rerender(<PollBar poll={mk()} voted panelOpen={false} onOpen={open} />); expect(screen.getByTestId("poll-bar-open")).toHaveTextContent("See results");
    rerender(<PollBar poll={mk()} voted panelOpen onOpen={open} />); expect(screen.queryByTestId("poll-bar")).toBeNull();
    rerender(<PollBar poll={undefined} voted={false} panelOpen={false} onOpen={open} />); expect(screen.queryByTestId("poll-bar")).toBeNull();
  });
});

describe("keeping the polls current (the same feed for accounts and guests)", () => {
  const harness = (isGuest: boolean) => {
    const handlers: Record<string, (p: unknown) => void> = {}; const bound: { table: string; filter: string }[] = []; let subscribed: ((s: string) => void) | null = null;
    const rows = [mk({ poll_id: "p1", seq: 1, status: "closed" })]; const mine = [{ poll_id: "p1", choices: [1] }];
    const chain: any = { on: (_: string, cfg: { table: string; filter: string }, h: (p: unknown) => void) => { bound.push({ table: cfg.table, filter: cfg.filter }); handlers[cfg.table] = h; return chain; }, subscribe: (cb: (s: string) => void) => { subscribed = cb; return chain; } };
    const rpc = vi.fn(async (fn: string) => ({ data: fn === "meeting_poll_my_votes" ? mine : null, error: null }));
    const from = vi.fn(() => ({ select: () => ({ eq: () => ({ order: async () => ({ data: rows, error: null }) }) }) }));
    const client: any = { channel: vi.fn(() => chain), removeChannel: vi.fn() };
    const wrapper = ({ children }: { children: ReactNode }) => <MeetingClientProvider value={{ client, db: { from, rpc } as never, myId: "me", myName: "Me", isGuest }}>{children}</MeetingClientProvider>;
    return { handlers, bound, client, rpc, rows, wrapper, fire: (s: string) => subscribed?.(s) };
  };
  it("loads the polls and my own choices, and listens to one table only (the one a guest can read), for this meeting", async () => {
    for (const guest of [false, true]) {
      const h = harness(guest); const { result } = renderHook(() => usePolls("m1", "me", true), { wrapper: h.wrapper });
      await waitFor(() => expect(result.current.loaded).toBe(true)); expect(result.current.polls.map((p) => p.poll_id)).toEqual(["p1"]); expect(result.current.mine.get("p1")).toEqual([1]);
      await waitFor(() => expect(h.bound).toEqual([{ table: "meeting_polls", filter: "meeting_id=eq.m1" }])); expect(h.client.channel).toHaveBeenCalledWith("meeting-polls:m1");
      cleanup();
    }
  });
  it("a new poll and each vote arrive from the feed and the counts move; a row that cannot be read as a poll makes it ask the database instead", async () => {
    const h = harness(false); const { result } = renderHook(() => usePolls("m1", "me", true), { wrapper: h.wrapper }); await waitFor(() => expect(h.handlers.meeting_polls).toBeDefined());
    act(() => h.handlers.meeting_polls({ new: { ...mk({ poll_id: "p2", seq: 2, counts: [0, 0, 0], voters: 0 }) } })); expect(result.current.polls[0]).toMatchObject({ poll_id: "p2", status: "open", counts: [0, 0, 0] });
    act(() => h.handlers.meeting_polls({ new: { ...mk({ poll_id: "p2", seq: 2, counts: [1, 0, 0], voters: 1 }) } })); expect(result.current.polls.find((p) => p.poll_id === "p2")!.counts).toEqual([1, 0, 0]); expect(result.current.polls).toHaveLength(2);
    act(() => h.handlers.meeting_polls({ new: { ...mk({ poll_id: "p2", seq: 2, counts: [1, 0, 0], voters: 1, status: "closed" }) } })); expect(result.current.polls.find((p) => p.poll_id === "p2")!.status).toBe("closed");
    const before = h.rpc.mock.calls.length; act(() => h.handlers.meeting_polls({ new: { poll_id: "p2" } })); await waitFor(() => expect(h.rpc.mock.calls.length).toBeGreaterThan(before));
  });
  it("catches up when the feed connects, sends votes, starts and closes through the database's functions only, and returns the refusal text", async () => {
    const h = harness(false); const { result } = renderHook(() => usePolls("m1", "me", true), { wrapper: h.wrapper }); await waitFor(() => expect(result.current.loaded).toBe(true));
    const n = h.rpc.mock.calls.length; act(() => h.fire("SUBSCRIBED")); await waitFor(() => expect(h.rpc.mock.calls.length).toBeGreaterThan(n));
    expect(await result.current.start("Q", ["a", "b"], true, false)).toBeNull(); expect(h.rpc).toHaveBeenCalledWith("meeting_poll_start", { p_meeting: "m1", p_question: "Q", p_options: ["a", "b"], p_multiple: true, p_anonymous: false });
    expect(await result.current.vote("p9", [3, 1])).toBeNull(); expect(h.rpc).toHaveBeenCalledWith("meeting_poll_vote", { p_poll: "p9", p_choices: [3, 1] }); await waitFor(() => expect(result.current.mine.get("p9")).toEqual([1, 3]));
    expect(await result.current.close("p9")).toBeNull(); expect(h.rpc).toHaveBeenCalledWith("meeting_poll_close", { p_poll: "p9" });
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: "MEETING_POLL_CLOSED" } } as never); expect(await result.current.vote("p1", [2])).toContain("MEETING_POLL_CLOSED");
  });
  it("does nothing until it is switched on, and stops listening when the person leaves", async () => {
    const h = harness(false); const off = renderHook(() => usePolls("m1", "me", false), { wrapper: h.wrapper }); await new Promise((r) => setTimeout(r, 20)); expect(h.client.channel).not.toHaveBeenCalled(); expect(h.rpc).not.toHaveBeenCalled(); off.unmount();
    const on = renderHook(() => usePolls("m1", "me", true), { wrapper: h.wrapper }); await waitFor(() => expect(h.client.channel).toHaveBeenCalled()); on.unmount(); expect(h.client.removeChannel).toHaveBeenCalled();
  });
});

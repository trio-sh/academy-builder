import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useAttendancePing, PING_EVERY_MS } from "@/components/meeting/useAttendancePing";

const calls = () => rpc.mock.calls.map((c) => [c[0], (c[1] as any).p_leaving] as const);
const rpc = vi.fn(); const db = { rpc: (...a: unknown[]) => rpc(...a) } as any;
beforeEach(() => { vi.useFakeTimers(); rpc.mockReset(); rpc.mockResolvedValue({ data: null, error: null }); });
afterEach(() => { vi.useRealTimers(); });

describe("telling the server a person is in the room", () => {
  it("does nothing until the person is live, and nothing without a meeting", () => {
    renderHook(() => useAttendancePing(db, "m1", false)); renderHook(() => useAttendancePing(db, undefined, true)); vi.advanceTimersByTime(PING_EVERY_MS * 3); expect(rpc).not.toHaveBeenCalled();
  });
  it("pings at once, then every 30 seconds, for that meeting", () => {
    renderHook(() => useAttendancePing(db, "m1", true)); expect(calls()).toEqual([["meeting_attendance_ping", false]]); expect((rpc.mock.calls[0][1] as any).p_meeting).toBe("m1");
    vi.advanceTimersByTime(PING_EVERY_MS); expect(rpc).toHaveBeenCalledTimes(2); vi.advanceTimersByTime(PING_EVERY_MS * 2); expect(rpc).toHaveBeenCalledTimes(4);
  });
  it("says goodbye once when the person leaves (goes from live to not live) and stops pinging", () => {
    const { rerender } = renderHook(({ live }) => useAttendancePing(db, "m1", live), { initialProps: { live: true } });
    rerender({ live: false }); expect(calls().at(-1)).toEqual(["meeting_attendance_ping", true]); const n = rpc.mock.calls.length; vi.advanceTimersByTime(PING_EVERY_MS * 4); expect(rpc).toHaveBeenCalledTimes(n);
  });
  it("says goodbye when the page is closed or left, and removes its listener", () => {
    const { unmount } = renderHook(() => useAttendancePing(db, "m1", true)); rpc.mockClear(); window.dispatchEvent(new Event("pagehide")); expect(calls()).toEqual([["meeting_attendance_ping", true]]);
    unmount(); rpc.mockClear(); window.dispatchEvent(new Event("pagehide")); expect(rpc).not.toHaveBeenCalled();
  });
  it("a failing server, or one that throws, never breaks the call", () => {
    rpc.mockRejectedValue(new Error("down")); expect(() => renderHook(() => useAttendancePing(db, "m1", true))).not.toThrow();
    rpc.mockImplementation(() => { throw new Error("sync"); }); expect(() => renderHook(() => useAttendancePing(db, "m2", true))).not.toThrow();
  });
});

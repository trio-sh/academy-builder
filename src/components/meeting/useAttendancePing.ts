import { useEffect } from "react";

export const PING_EVERY_MS = 30_000;
type Rpc = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<unknown> };

/** While a person is in the room, tell the server so (the attendance record): at once, every 30 seconds, and once more when they leave or close the page. The server decides whether it counts (let in, meeting open); a failure is never shown. */
export function useAttendancePing(db: Rpc, meetingId: string | undefined, live: boolean) {
  useEffect(() => {
    if (!live || !meetingId) return;
    const ping = (leaving: boolean) => { try { void Promise.resolve(db.rpc("meeting_attendance_ping", { p_meeting: meetingId, p_leaving: leaving })).catch(() => {}); } catch { /* never in the way of the call */ } };
    ping(false);
    const timer = setInterval(() => ping(false), PING_EVERY_MS);
    const bye = () => ping(true);
    window.addEventListener("pagehide", bye);
    return () => { clearInterval(timer); window.removeEventListener("pagehide", bye); ping(true); };
  }, [db, meetingId, live]);
}

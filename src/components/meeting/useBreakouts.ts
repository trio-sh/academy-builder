import { useCallback, useEffect, useRef, useState } from "react";
import { useMeetingClient } from "./MeetingClientContext";
import { ensureRealtimeAuth } from "@/lib/meeting/session";

export interface BreakoutState { open: boolean; names: string[]; allowChoice: boolean; endsAt: number | null; round: number; assignments: Map<string, number | null>; loaded: boolean }
const EMPTY: BreakoutState = { open: false, names: [], allowChoice: false, endsAt: null, round: 0, assignments: new Map(), loaded: false };

/**
 * The breakout rooms of a meeting as the database says them, kept current through realtime (accounts and guests alike read the same two tables). When the time limit passes, this screen tells the server so the rooms close
 * for everyone (any screen may; it does not depend on the host's being open).
 */
export function useBreakouts(meetingId: string, enabled: boolean) {
  const { client: supabase, db } = useMeetingClient();
  const [state, setState] = useState<BreakoutState>(EMPTY);
  const live = useRef(true);

  const reload = useCallback(async () => {
    const [{ data: b }, { data: a }] = await Promise.all([
      db.from("meeting_breakouts").select("status,room_names,allow_choice,ends_at,round").eq("meeting_id", meetingId).maybeSingle(),
      db.from("meeting_breakout_assignments").select("user_id,room").eq("meeting_id", meetingId),
    ]);
    if (!live.current) return;
    setState({ open: b?.status === "open", names: (b?.room_names ?? []) as string[], allowChoice: !!b?.allow_choice, endsAt: b?.ends_at ? new Date(b.ends_at).getTime() : null, round: b?.round ?? 0,
      assignments: new Map(((a ?? []) as { user_id: string; room: number | null }[]).map((r) => [r.user_id, r.room])), loaded: true });
  }, [meetingId, db]);

  useEffect(() => { live.current = true; if (enabled) void reload(); return () => { live.current = false; }; }, [enabled, reload]);

  useEffect(() => {
    if (!enabled) return;
    let ch: ReturnType<typeof supabase.channel> | null = null; let on = true;
    void ensureRealtimeAuth(supabase).then(() => {
      if (!on) return;
      const f = (table: string) => ({ event: "*", schema: "public", table, filter: `meeting_id=eq.${meetingId}` });
      ch = supabase.channel(`meeting-breakouts:${meetingId}`)
        .on("postgres_changes" as any, f("meeting_breakouts"), () => void reload())
        .on("postgres_changes" as any, f("meeting_breakout_assignments"), (p: any) => {
          const r = p.new; if (!r?.user_id) return;
          setState((cur) => ({ ...cur, assignments: new Map(cur.assignments).set(r.user_id, r.room ?? null) }));
        })
        .subscribe((status: string) => { if (status === "SUBSCRIBED") void reload(); });        // catch anything that changed while the feed was starting
    });
    return () => { on = false; if (ch) void supabase.removeChannel(ch); };
  }, [enabled, meetingId, reload, supabase]);

  // the time limit: when it passes, tell the server (it closes the rooms if it agrees); a little after, in case this screen's clock ran early
  useEffect(() => {
    if (!state.open || !state.endsAt) return;
    const wait = Math.max(0, state.endsAt - Date.now()) + 500;
    const t = setTimeout(() => { void db.rpc("meeting_breakout_expire", { p_meeting: meetingId }).then(() => void reload()); }, wait);
    return () => clearTimeout(t);
  }, [state.open, state.endsAt, meetingId, db, reload]);

  return { ...state, reload };
}

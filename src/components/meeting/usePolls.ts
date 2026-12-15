import { useCallback, useEffect, useRef, useState } from "react";
import { useMeetingClient } from "./MeetingClientContext";
import { ensureRealtimeAuth } from "@/lib/meeting/session";
import { normalisePoll, orderPolls, type Poll } from "@/lib/meeting/polls";

export interface Voter { voter_id: string; display_name: string; choices: number[] }
export interface PollsState {
  polls: Poll[]; mine: Map<string, number[]>; loaded: boolean;
  start: (q: string, options: string[], multiple: boolean, anonymous: boolean) => Promise<string | null>;
  vote: (pollId: string, choices: number[]) => Promise<string | null>;
  close: (pollId: string) => Promise<string | null>;
  voters: (pollId: string) => Promise<{ rows: Voter[]; error: string | null }>;
}

/**
 * The polls of one meeting, kept current. They arrive over realtime from the one table that holds the question, the options and the counts (readable by guests too, so a guest's feed works). What each person
 * chose is kept apart and read only for oneself. Anything missed while the feed starts is fetched when it connects.
 */
export function usePolls(meetingId: string, myId: string, enabled: boolean): PollsState {
  const { client: supabase, db } = useMeetingClient();
  const [polls, setPolls] = useState<Poll[]>([]);
  const [mine, setMine] = useState<Map<string, number[]>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const live = useRef(true);

  const loadMine = useCallback(async () => {
    const { data } = await db.rpc("meeting_poll_my_votes", { p_meeting: meetingId });
    if (!live.current || !Array.isArray(data)) return;
    setMine((cur) => { const n = new Map(cur); for (const r of data as { poll_id: string; choices: number[] }[]) n.set(r.poll_id, r.choices); return n; });
  }, [db, meetingId]);
  const reload = useCallback(async () => {
    const { data } = await db.from("meeting_polls").select("*").eq("meeting_id", meetingId).order("seq");
    if (!live.current) return;
    setPolls(orderPolls(((data ?? []) as unknown[]).map(normalisePoll).filter((p): p is Poll => !!p)));
    await loadMine(); if (live.current) setLoaded(true);
  }, [db, meetingId, loadMine]);

  useEffect(() => { live.current = true; if (enabled && myId) void reload(); return () => { live.current = false; }; }, [enabled, myId, reload]);
  useEffect(() => {
    if (!enabled || !myId) return;
    let ch: ReturnType<typeof supabase.channel> | null = null; let on = true;
    void ensureRealtimeAuth(supabase).then(() => {
      if (!on) return;
      ch = supabase.channel(`meeting-polls:${meetingId}`)
        .on("postgres_changes" as never, { event: "*", schema: "public", table: "meeting_polls", filter: `meeting_id=eq.${meetingId}` } as never, (p: { new?: unknown }) => {
          const poll = normalisePoll(p.new); if (!poll) { void reload(); return; }          // a row that cannot be read as a poll: ask the database instead
          setPolls((cur) => orderPolls([...cur.filter((x) => x.poll_id !== poll.poll_id), poll]));
        })
        .subscribe((status: string) => { if (status === "SUBSCRIBED") void reload(); });
    });
    return () => { on = false; if (ch) void supabase.removeChannel(ch); };
  }, [enabled, myId, meetingId, supabase, reload]);

  const start = useCallback(async (q: string, options: string[], multiple: boolean, anonymous: boolean) => {
    const { error } = await db.rpc("meeting_poll_start", { p_meeting: meetingId, p_question: q, p_options: options, p_multiple: multiple, p_anonymous: anonymous });
    if (!error) void reload(); return error?.message ?? null;
  }, [db, meetingId, reload]);
  const vote = useCallback(async (pollId: string, choices: number[]) => {
    const { error } = await db.rpc("meeting_poll_vote", { p_poll: pollId, p_choices: choices });
    if (!error) { setMine((cur) => new Map(cur).set(pollId, [...choices].sort((a, b) => a - b))); void reload(); }
    return error?.message ?? null;
  }, [db, reload]);
  const close = useCallback(async (pollId: string) => { const { error } = await db.rpc("meeting_poll_close", { p_poll: pollId }); if (!error) void reload(); return error?.message ?? null; }, [db, reload]);
  const voters = useCallback(async (pollId: string) => {
    const { data, error } = await db.rpc("meeting_poll_voters", { p_poll: pollId });
    return { rows: (Array.isArray(data) ? data : []) as Voter[], error: error?.message ?? null };
  }, [db]);
  return { polls, mine, loaded, start, vote, close, voters };
}

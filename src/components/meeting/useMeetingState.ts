import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { ensureRealtimeAuth } from "@/lib/meeting/session";
import { displayName, type MeetingKind } from "@/lib/meeting/logic";

// the meeting tables are newer than the generated types
export const db = supabase as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };

export interface MeetingRow { meeting_id: string; kind: MeetingKind; title: string; host_id: string; status: "open" | "ended"; locked: boolean; waiting_room: boolean; starts_at: string | null; duration_minutes: number | null; timezone: string | null; series_id: string | null; series_index: number | null; recurrence: string }
export interface Member { user_id: string; member_role: "host" | "guest"; name: string }
export type Admission = "waiting" | "admitted" | "denied" | "removed";
export interface Hand { user_id: string; raised_at: string }

/**
 * Everything the database says about one meeting, kept current: the meeting (locked, waiting room, ended), who is in and who is waiting, whose hand is up (in order) and who the host has muted.
 * Changes arrive from the database through realtime, so each screen acts on the database's word, not on anything a person claims on the call's channel.
 */
export function useMeetingState(meetingId: string, myId: string, enabled: boolean) {
  const [meeting, setMeeting] = useState<MeetingRow | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [admissions, setAdmissions] = useState<Map<string, Admission>>(new Map());
  const [hands, setHands] = useState<Hand[]>([]);
  const [hostMuted, setHostMuted] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const live = useRef(true);

  const reload = useCallback(async () => {
    if (!myId) return;
    const { data: m } = await db.from("meetings").select("*").eq("meeting_id", meetingId).maybeSingle();
    if (!live.current) return;
    setMeeting(m ?? null);
    if (!m) { setLoaded(true); return; }
    const [{ data: mem }, { data: adm }, { data: hd }, { data: mu }] = await Promise.all([
      db.from("meeting_members").select("user_id,member_role").eq("meeting_id", meetingId),
      db.from("meeting_admissions").select("user_id,status").eq("meeting_id", meetingId),
      db.from("meeting_hands").select("user_id,raised_at").eq("meeting_id", meetingId).eq("raised", true).order("raised_at"),
      db.from("meeting_mutes").select("user_id").eq("meeting_id", meetingId).eq("host_muted", true),
    ]);
    const ids = (mem ?? []).map((r: any) => r.user_id);
    const { data: profs } = await db.from("profiles").select("id,first_name,last_name,email").in("id", ids);
    const names = new Map((profs ?? []).map((p: any) => [p.id, displayName(p)]));
    if (!live.current) return;
    setMembers((mem ?? []).map((r: any) => ({ user_id: r.user_id, member_role: r.member_role, name: names.get(r.user_id) ?? "Guest" })));
    setAdmissions(new Map((adm ?? []).map((r: any) => [r.user_id, r.status as Admission])));
    setHands(hd ?? []); setHostMuted(new Set((mu ?? []).map((r: any) => r.user_id)));
    setLoaded(true);
  }, [meetingId, myId]);

  useEffect(() => { live.current = true; if (enabled) void reload(); return () => { live.current = false; }; }, [enabled, reload]);

  useEffect(() => {
    if (!enabled || !myId) return;
    let ch: ReturnType<typeof supabase.channel> | null = null; let on = true;
    void ensureRealtimeAuth(supabase).then(() => {
      if (!on) return;
      const f = (table: string) => ({ event: "*", schema: "public", table, filter: `meeting_id=eq.${meetingId}` });
      ch = supabase.channel(`meeting-state:${meetingId}`)
        .on("postgres_changes" as any, { ...f("meetings"), event: "UPDATE", filter: `meeting_id=eq.${meetingId}` }, (p: any) => setMeeting((cur) => (cur ? { ...cur, ...p.new } : cur)))
        .on("postgres_changes" as any, f("meeting_admissions"), (p: any) => { const r = p.new; if (r?.user_id) setAdmissions((cur) => new Map(cur).set(r.user_id, r.status)); })
        .on("postgres_changes" as any, f("meeting_hands"), (p: any) => {
          const r = p.new; if (!r?.user_id) return;
          setHands((cur) => { const rest = cur.filter((h) => h.user_id !== r.user_id); return r.raised ? [...rest, { user_id: r.user_id, raised_at: r.raised_at }].sort((a, b) => a.raised_at.localeCompare(b.raised_at)) : rest; });
        })
        .on("postgres_changes" as any, f("meeting_mutes"), (p: any) => {
          const r = p.new; if (!r?.user_id) return;
          setHostMuted((cur) => { const n = new Set(cur); if (r.host_muted) n.add(r.user_id); else n.delete(r.user_id); return n; });
        })
        .subscribe((status: string) => { if (status === "SUBSCRIBED") void reload(); });      // catch anything that changed while the feed was starting
    });
    return () => { on = false; if (ch) void supabase.removeChannel(ch); };
  }, [enabled, meetingId, myId, reload]);

  const nameOf = useCallback((uid: string) => members.find((m) => m.user_id === uid)?.name ?? "Guest", [members]);
  return { meeting, members, admissions, hands, hostMuted, loaded, reload, nameOf };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase as appClient } from "@/integrations/supabase/client";
import { useMeetingClient } from "./MeetingClientContext";
import { ensureRealtimeAuth } from "@/lib/meeting/session";
import type { MeetingKind } from "@/lib/meeting/logic";

// the meeting tables are newer than the generated types
export const db = appClient as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };

export interface MeetingRow { meeting_id: string; kind: MeetingKind; title: string; host_id: string; status: "open" | "ended"; locked: boolean; waiting_room: boolean; starts_at: string | null; duration_minutes: number | null; timezone: string | null; series_id: string | null; series_index: number | null; recurrence: string; transcribe: boolean; recording: boolean; recording_id: string | null; transcript_cleared_at: string | null; wrapup_status: "pending" | "working" | "done" | "skipped" | "failed" | null; wrapup_posted_at: string | null; wrapup_emailed_at: string | null }
export interface Member { user_id: string; member_role: "host" | "guest"; name: string }
export type Admission = "waiting" | "admitted" | "denied" | "removed";
export interface Hand { user_id: string; raised_at: string }
export interface CaptionRow { caption_id: number; speaker_id: string | null; body: string; spoken_at: string }
export interface ConsentRow { user_id: string; agreed: boolean }
export interface RecordingRow { recording_id: string; started_at: string; status: "recording" | "ready" | "deleted"; parts: number; seconds: number }

/**
 * Everything the database says about one meeting, kept current: the meeting (locked, waiting room, ended), who is in and who is waiting, whose hand is up (in order) and who the host has muted.
 * Changes arrive from the database through realtime, so each screen acts on the database's word, not on anything a person claims on the call's channel.
 */
export function useMeetingState(meetingId: string, myId: string, enabled: boolean) {
  const { client: supabase, db, isGuest } = useMeetingClient();
  const [meeting, setMeeting] = useState<MeetingRow | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [admissions, setAdmissions] = useState<Map<string, Admission>>(new Map());
  const [hands, setHands] = useState<Hand[]>([]);
  const [hostMuted, setHostMuted] = useState<Set<string>>(new Set());
  const [captions, setCaptions] = useState<CaptionRow[]>([]);
  const [consents, setConsents] = useState<ConsentRow[]>([]);
  const [notes, setNotes] = useState<string | null>(null);
  const [recordings, setRecordings] = useState<RecordingRow[]>([]);
  const [recConsents, setRecConsents] = useState<ConsentRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const live = useRef(true);
  const knownIds = useRef<Set<string>>(new Set());

  const reload = useCallback(async () => {
    if (!myId) return;
    const { data: m } = await db.from("meetings").select("*").eq("meeting_id", meetingId).maybeSingle();
    if (!live.current) return;
    setMeeting(m ?? null);
    if (!m) { setLoaded(true); return; }
    const [{ data: mem }, { data: adm }, { data: hd }, { data: mu }, { data: cap }, { data: con }, { data: nt }, { data: recs }, { data: rcon }] = await Promise.all([
      db.from("meeting_members").select("user_id,member_role").eq("meeting_id", meetingId),
      db.from("meeting_admissions").select("user_id,status").eq("meeting_id", meetingId),
      db.from("meeting_hands").select("user_id,raised_at").eq("meeting_id", meetingId).eq("raised", true).order("raised_at"),
      db.from("meeting_mutes").select("user_id").eq("meeting_id", meetingId).eq("host_muted", true),
      db.from("meeting_captions").select("caption_id,speaker_id,body,spoken_at").eq("meeting_id", meetingId).order("caption_id").limit(5000),
      db.from("meeting_transcript_consent").select("user_id,agreed").eq("meeting_id", meetingId),
      isGuest ? Promise.resolve({ data: null }) : db.from("meeting_notes").select("body").eq("meeting_id", meetingId).maybeSingle(),      // guests never read notes
      isGuest ? Promise.resolve({ data: [] }) : db.from("meeting_recordings").select("recording_id,started_at,status,parts,seconds").eq("meeting_id", meetingId).neq("status", "deleted").order("started_at"),
      isGuest ? Promise.resolve({ data: [] }) : db.from("meeting_recording_consent").select("user_id,agreed").eq("meeting_id", meetingId),
    ]);
    const { data: ros } = await db.rpc("meeting_roster", { p_meeting: meetingId });          // everyone's name, accounts and guests alike, no email addresses
    const names = new Map((ros ?? []).map((p: any) => [p.user_id, p.display_name]));
    if (!live.current) return;
    knownIds.current = new Set((mem ?? []).map((r: any) => r.user_id));
    setMembers((mem ?? []).map((r: any) => ({ user_id: r.user_id, member_role: r.member_role, name: names.get(r.user_id) ?? "Guest" })));
    setAdmissions(new Map((adm ?? []).map((r: any) => [r.user_id, r.status as Admission])));
    setHands(hd ?? []); setHostMuted(new Set((mu ?? []).map((r: any) => r.user_id)));
    setCaptions(cap ?? []); setConsents(con ?? []); setNotes(nt?.body ?? null); setRecordings(recs ?? []); setRecConsents(rcon ?? []);
    setLoaded(true);
  }, [meetingId, myId, db, isGuest]);

  useEffect(() => { live.current = true; if (enabled) void reload(); return () => { live.current = false; }; }, [enabled, reload]);

  useEffect(() => {
    if (!enabled || !myId) return;
    let ch: ReturnType<typeof supabase.channel> | null = null; let on = true;
    void ensureRealtimeAuth(supabase).then(() => {
      if (!on) return;
      const f = (table: string) => ({ event: "*", schema: "public", table, filter: `meeting_id=eq.${meetingId}` });
      const chain = supabase.channel(`meeting-state:${meetingId}`)
        .on("postgres_changes" as any, { ...f("meetings"), event: "UPDATE", filter: `meeting_id=eq.${meetingId}` }, (p: any) => {
          setMeeting((cur) => (cur ? { ...cur, ...p.new } : cur));
          if (p.new?.transcript_cleared_at) { setCaptions([]); setNotes(null); }          // the host deleted the transcript
        })
        .on("postgres_changes" as any, { ...f("meeting_captions"), event: "INSERT" }, (p: any) => {
          const r = p.new; if (!r?.caption_id) return;
          setCaptions((cur) => (cur.some((x) => x.caption_id === r.caption_id) ? cur : [...cur, { caption_id: r.caption_id, speaker_id: r.speaker_id, body: r.body, spoken_at: r.spoken_at }].sort((a, b) => a.caption_id - b.caption_id)));
        })
        .on("postgres_changes" as any, f("meeting_transcript_consent"), (p: any) => { const r = p.new; if (r?.user_id) setConsents((cur) => [...cur.filter((c) => c.user_id !== r.user_id), { user_id: r.user_id, agreed: r.agreed }]); })

        .on("postgres_changes" as any, f("meeting_admissions"), (p: any) => {
          const r = p.new; if (!r?.user_id) return;
          setAdmissions((cur) => new Map(cur).set(r.user_id, r.status));
          if (!knownIds.current.has(r.user_id)) void reload();          // someone new (a guest arriving): fetch the list of people and their names
        })
        .on("postgres_changes" as any, f("meeting_hands"), (p: any) => {
          const r = p.new; if (!r?.user_id) return;
          setHands((cur) => { const rest = cur.filter((h) => h.user_id !== r.user_id); return r.raised ? [...rest, { user_id: r.user_id, raised_at: r.raised_at }].sort((a, b) => a.raised_at.localeCompare(b.raised_at)) : rest; });
        })
        .on("postgres_changes" as any, f("meeting_mutes"), (p: any) => {
          const r = p.new; if (!r?.user_id) return;
          setHostMuted((cur) => { const n = new Set(cur); if (r.host_muted) n.add(r.user_id); else n.delete(r.user_id); return n; });
        })
        ;
      // a guest cannot read notes, and a feed that asks for a table the person cannot read fails as a whole: so only people with accounts ask
      if (!isGuest) {
        chain.on("postgres_changes" as any, f("meeting_notes"), (p: any) => { if (p.new?.body) setNotes(p.new.body); });
        chain.on("postgres_changes" as any, f("meeting_recordings"), () => void reload());
        chain.on("postgres_changes" as any, f("meeting_recording_consent"), (p: any) => { const r = p.new; if (r?.user_id) setRecConsents((cur) => [...cur.filter((c) => c.user_id !== r.user_id), { user_id: r.user_id, agreed: r.agreed }]); });
      }
      ch = chain.subscribe((status: string) => { if (status === "SUBSCRIBED") void reload(); });      // catch anything that changed while the feed was starting
    });
    return () => { on = false; if (ch) void supabase.removeChannel(ch); };
  }, [enabled, meetingId, myId, reload, supabase, isGuest]);

  const nameOf = useCallback((uid: string) => members.find((m) => m.user_id === uid)?.name ?? "Guest", [members]);
  return { meeting, members, admissions, hands, hostMuted, captions, consents, notes, recordings, recConsents, loaded, reload, nameOf };
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Copy, MessageSquare, Mic, MicOff, MonitorUp, PhoneOff, Users, Video, VideoOff } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { VideoTile } from "@/components/meeting/VideoTile";
import { MeetingSession, ensureRealtimeAuth, fetchIceServers, openLocalMedia } from "@/lib/meeting/session";
import { KIND_LABEL, MEETING_ID, displayName, explain, meetingLink, type MeetingKind } from "@/lib/meeting/logic";

// the meeting tables are newer than the generated types
const db = supabase as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
interface MeetingRow { meeting_id: string; kind: MeetingKind; title: string; host_id: string; status: "open" | "ended" }
interface Member { user_id: string; member_role: "host" | "guest"; name: string }
interface Chat { message_id: number; sender_id: string; body: string; created_at: string }

type Phase = "loading" | "unavailable" | "ended" | "lobby" | "joining" | "live" | "left";

export default function MeetingRoom() {
  const { id = "" } = useParams();
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>("loading");
  const [meeting, setMeeting] = useState<MeetingRow | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [relay, setRelay] = useState(true);
  const [, force] = useState(0);
  const session = useRef<MeetingSession | null>(null);
  const [chat, setChat] = useState<Chat[]>([]);
  const [panel, setPanel] = useState<"chat" | "people" | null>("chat");
  const [draft, setDraft] = useState("");
  const [unread, setUnread] = useState(0);
  const myId = user?.id ?? "";
  const myName = displayName(profile as any);
  const nameOf = useMemo(() => { const m = new Map(members.map((x) => [x.user_id, x.name])); return (uid: string) => m.get(uid) ?? "Guest"; }, [members]);

  // the meeting and who is in it; a stranger, or a made-up address, gets nothing (the database shows a person only the meetings they are in)
  useEffect(() => {
    if (!MEETING_ID.test(id) || !myId) { if (!MEETING_ID.test(id)) setPhase("unavailable"); return; }
    let live = true;
    (async () => {
      const { data: m } = await db.from("meetings").select("meeting_id,kind,title,host_id,status").eq("meeting_id", id).maybeSingle();
      if (!live) return;
      if (!m) return setPhase("unavailable");
      setMeeting(m);
      const { data: rows } = await db.from("meeting_members").select("user_id,member_role").eq("meeting_id", id);
      const ids = (rows ?? []).map((r: any) => r.user_id);
      const { data: profs } = await db.from("profiles").select("id,first_name,last_name,email").in("id", ids);
      const names = new Map((profs ?? []).map((p: any) => [p.id, displayName(p)]));
      setMembers((rows ?? []).map((r: any) => ({ user_id: r.user_id, member_role: r.member_role, name: names.get(r.user_id) ?? "Guest" })));
      const { data: msgs } = await db.from("meeting_messages").select("message_id,sender_id,body,created_at").eq("meeting_id", id).order("message_id");
      setChat(msgs ?? []);
      setPhase(m.status === "ended" ? "ended" : "lobby");
    })();
    return () => { live = false; };
  }, [id, myId]);

  // chat and the end of the meeting arrive from the database, so the sender and the status are the database's word, not a claim made on the channel
  useEffect(() => {
    if (!meeting || phase === "unavailable" || phase === "loading") return;
    let ch: ReturnType<typeof supabase.channel> | null = null; let live = true;
    void ensureRealtimeAuth(supabase).then(() => {
      if (!live) return;
      ch = supabase.channel(`meeting-feed:${id}`)
        .on("postgres_changes" as any, { event: "INSERT", schema: "public", table: "meeting_messages", filter: `meeting_id=eq.${id}` }, (p: any) => {
          setChat((c) => (c.some((x) => x.message_id === p.new.message_id) ? c : [...c, p.new]));
          setUnread((n) => n + 1);
        })
        .on("postgres_changes" as any, { event: "UPDATE", schema: "public", table: "meetings", filter: `meeting_id=eq.${id}` }, (p: any) => {
          if (p.new?.status === "ended") { void session.current?.leave(); session.current = null; setPhase("ended"); toast("The host ended the meeting."); }
        })
        .subscribe();
    });
    return () => { live = false; if (ch) void supabase.removeChannel(ch); };
  }, [id, meeting, phase === "unavailable" || phase === "loading"]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { void session.current?.leave(); }, []);
  useEffect(() => { if (panel === "chat") setUnread(0); }, [panel, chat.length]);

  const join = useCallback(async () => {
    if (!meeting || !myId) return;
    setError(null); setPhase("joining");
    const [media, ice] = await Promise.all([openLocalMedia(), fetchIceServers(supabase, id)]);
    setNote(media.note); setRelay(ice.relay);
    const s = new MeetingSession({ client: supabase, meetingId: id, me: { id: myId, name: myName }, iceServers: ice.servers, local: media.stream });
    s.subscribe(() => force((n) => n + 1));
    try { await s.join(); session.current = s; setPhase("live"); }
    catch (e) { await s.leave(); setError((e as Error).message); setPhase("lobby"); }
  }, [meeting, myId, myName, id]);

  const leave = async () => { await session.current?.leave(); session.current = null; setPhase("left"); };
  const endForAll = async () => {
    const { error: err } = await db.rpc("meeting_end", { p_meeting: id });
    if (err) return toast.error(explain(err.message));
    await session.current?.leave(); session.current = null; setPhase("ended");
  };
  const send = async () => {
    const body = draft.trim(); if (!body) return;
    setDraft("");
    const { error: err } = await db.rpc("meeting_post_message", { p_meeting: id, p_body: body });
    if (err) { toast.error(explain(err.message)); setDraft(body); }
  };
  const share = async () => { try { session.current?.sharing ? await session.current.stopShare() : await session.current?.startShare(); } catch { /* the person closed the picker */ } };

  // keyboard-free for phase 1: buttons only (shortcuts come in phase 2)
  const s = session.current;
  const peers = s ? [...s.peers.values()] : [];
  const isHost = meeting?.host_id === myId;

  if (phase === "loading") return <Centered>Opening the meeting…</Centered>;
  if (phase === "unavailable") return <Centered title="This meeting is not available"><p>It may not exist, or you may not be invited. Ask the person who started it to invite you.</p><Link className="underline" to="/meetings">Your meetings</Link></Centered>;
  if (phase === "ended") return <Centered title="This meeting has ended"><Link className="underline" to="/meetings">Your meetings</Link></Centered>;
  if (phase === "left") return <Centered title="You left the meeting"><div className="flex gap-4"><button className="underline" onClick={() => setPhase("lobby")}>Rejoin</button><Link className="underline" to="/meetings">Your meetings</Link></div></Centered>;

  if (phase === "lobby" || phase === "joining") return (
    <Centered title={meeting!.title}>
      <p className="text-sm text-slate-300" data-testid="meeting-kind">{KIND_LABEL[meeting!.kind]}</p>
      <p className="text-sm text-slate-300">Invited: {members.map((m) => m.name).join(", ")}</p>
      {error && <p role="alert" data-testid="meeting-error" className="text-red-300">{error}</p>}
      <button data-testid="meeting-join" disabled={phase === "joining"} onClick={join} className="rounded bg-indigo-600 px-5 py-2 font-semibold text-white disabled:opacity-50">{phase === "joining" ? "Joining…" : "Join the meeting"}</button>
      <p className="text-xs text-slate-400">Your browser will ask to use your camera and microphone.</p>
    </Centered>
  );

  return (
    <div className="flex h-screen flex-col bg-slate-950 text-white" data-testid="meeting-room">
      <header className="flex items-center gap-3 border-b border-white/10 px-4 py-2 text-sm">
        <span className="font-semibold">{meeting!.title}</span><span className="text-slate-400">{KIND_LABEL[meeting!.kind]}</span>
        <button className="ml-auto flex items-center gap-1 text-slate-300 hover:text-white" onClick={() => { void navigator.clipboard?.writeText(meetingLink(window.location.origin, id)); toast("Link copied"); }}><Copy className="h-4 w-4" />Copy link</button>
      </header>
      {note && <p className="bg-amber-500/15 px-4 py-1 text-xs text-amber-200" data-testid="meeting-note">{note}</p>}
      {!relay && <p className="bg-amber-500/15 px-4 py-1 text-xs text-amber-200" data-testid="meeting-no-relay">The relay service did not answer, so the call may not connect on strict networks.</p>}
      <div className="flex min-h-0 flex-1">
        <main className="grid min-w-0 flex-1 auto-rows-fr content-center gap-3 p-3 [grid-template-columns:repeat(auto-fit,minmax(18rem,1fr))]" data-testid="meeting-grid">
          <VideoTile testId="tile-self" self name={myName} stream={s?.sharing ? s.screenStream : s?.localStream ?? null} muted={s?.muted || !s?.hasMic} cameraOff={s?.cameraOff || !s?.hasCamera} sharing={s?.sharing} />
          {peers.map((p) => <VideoTile key={p.userId} testId={`tile-${p.userId}`} name={p.name} stream={p.stream} muted={p.muted} cameraOff={p.cameraOff} sharing={p.sharing} connection={p.connection} />)}
        </main>
        {panel && (
          <aside className="flex w-80 flex-col border-l border-white/10 bg-slate-900" data-testid={`panel-${panel}`}>
            {panel === "people" ? (
              <ul className="space-y-2 p-3 text-sm">
                {members.map((m) => { const here = m.user_id === myId || s?.peers.has(m.user_id); return <li key={m.user_id} className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${here ? "bg-emerald-400" : "bg-slate-600"}`} />{m.name}{m.member_role === "host" && <span className="text-xs text-slate-400">host</span>}<span className="ml-auto text-xs text-slate-400">{here ? "here" : "not here"}</span></li>; })}
              </ul>
            ) : (
              <>
                <ul className="flex-1 space-y-2 overflow-y-auto p-3 text-sm" data-testid="chat-list">
                  {chat.length === 0 && <li className="text-slate-400">No messages yet.</li>}
                  {chat.map((m) => <li key={m.message_id}><span className="font-semibold">{m.sender_id === myId ? "You" : nameOf(m.sender_id)}</span> <span className="text-xs text-slate-400">{new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span><div className="whitespace-pre-wrap break-words text-slate-200">{m.body}</div></li>)}
                </ul>
                <form className="flex gap-2 border-t border-white/10 p-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
                  <input data-testid="chat-input" value={draft} maxLength={2000} onChange={(e) => setDraft(e.target.value)} placeholder="Message everyone" className="min-w-0 flex-1 rounded bg-slate-800 px-2 py-1.5 text-sm" />
                  <button data-testid="chat-send" className="rounded bg-indigo-600 px-3 text-sm font-semibold">Send</button>
                </form>
              </>
            )}
          </aside>
        )}
      </div>
      <footer className="flex flex-wrap items-center justify-center gap-2 border-t border-white/10 p-3">
        <Ctl testId="ctl-mic" label={s?.muted ? "Unmute" : "Mute"} off={!!s?.muted || !s?.hasMic} disabled={!s?.hasMic} onClick={() => s?.setMuted(!s.muted)}>{s?.muted || !s?.hasMic ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}</Ctl>
        <Ctl testId="ctl-camera" label={s?.cameraOff ? "Camera on" : "Camera off"} off={!!s?.cameraOff || !s?.hasCamera} disabled={!s?.hasCamera} onClick={() => s?.setCameraOff(!s.cameraOff)}>{s?.cameraOff || !s?.hasCamera ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}</Ctl>
        <Ctl testId="ctl-share" label={s?.sharing ? "Stop sharing" : "Share screen"} off={false} active={!!s?.sharing} onClick={share}><MonitorUp className="h-5 w-5" /></Ctl>
        <Ctl testId="ctl-chat" label="Chat" off={false} active={panel === "chat"} onClick={() => setPanel(panel === "chat" ? null : "chat")}><span className="relative"><MessageSquare className="h-5 w-5" />{unread > 0 && panel !== "chat" && <span data-testid="chat-unread" className="absolute -right-2 -top-2 rounded-full bg-red-500 px-1 text-[10px]">{unread}</span>}</span></Ctl>
        <Ctl testId="ctl-people" label="People" off={false} active={panel === "people"} onClick={() => setPanel(panel === "people" ? null : "people")}><Users className="h-5 w-5" /></Ctl>
        <button data-testid="ctl-leave" onClick={leave} className="ml-2 flex items-center gap-2 rounded bg-slate-700 px-4 py-2 text-sm font-semibold hover:bg-slate-600"><PhoneOff className="h-4 w-4" />Leave</button>
        {isHost && <button data-testid="ctl-end" onClick={endForAll} className="flex items-center gap-2 rounded bg-red-600 px-4 py-2 text-sm font-semibold hover:bg-red-500">End for everyone</button>}
      </footer>
    </div>
  );
}

function Ctl({ children, label, onClick, off, active, disabled, testId }: { children: React.ReactNode; label: string; onClick: () => void; off: boolean; active?: boolean; disabled?: boolean; testId: string }) {
  return <button data-testid={testId} aria-label={label} title={label} aria-pressed={active ?? off} disabled={disabled} onClick={onClick}
    className={`grid h-11 w-11 place-items-center rounded-full ${off ? "bg-red-600" : active ? "bg-indigo-600" : "bg-slate-700 hover:bg-slate-600"} disabled:opacity-40`}>{children}</button>;
}
function Centered({ title, children }: { title?: string; children: React.ReactNode }) {
  return <div className="grid min-h-screen place-items-center bg-slate-950 p-6 text-white"><div className="max-w-md space-y-4 text-center">{title && <h1 className="font-serif text-2xl">{title}</h1>}{children}</div></div>;
}

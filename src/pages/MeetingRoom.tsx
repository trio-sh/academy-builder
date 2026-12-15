import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { BarChart3, Copy, Hand, LayoutGrid, Lock, LockOpen, Maximize, Mic, MicOff, Minimize, MonitorUp, MessageSquare, PhoneOff, Presentation, SmilePlus, Users, Video, VideoOff, Keyboard, Captions, FileText, Circle, Film, Aperture, DoorOpen } from "lucide-react";
import { toast } from "sonner";
import { useMeetingClient } from "@/components/meeting/MeetingClientContext";
import { useAttendancePing } from "@/components/meeting/useAttendancePing";
import { useBreakouts } from "@/components/meeting/useBreakouts";
import { BreakoutBanner, BreakoutPanel } from "@/components/meeting/BreakoutControls";
import { myRoom } from "@/lib/meeting/breakouts";
import { GuestLinkControls } from "@/components/meeting/GuestLinkControls";
import { RecordingsPanel } from "@/components/meeting/RecordingsPanel";
import { PollBar, PollsPanel } from "@/components/meeting/PollsPanel";
import { usePolls } from "@/components/meeting/usePolls";
import { useMeetingRecorder } from "@/components/meeting/useMeetingRecorder";
import { useBackgroundBlur } from "@/components/meeting/useBackgroundBlur";
import { LEVELS } from "@/lib/meeting/blur";
import { VideoTile } from "@/components/meeting/VideoTile";
import { PreJoin, type PreJoinResult } from "@/components/meeting/PreJoin";
import { useMeetingState } from "@/components/meeting/useMeetingState";
import { useActiveSpeaker } from "@/components/meeting/useActiveSpeaker";
import { TranscriptPanel, toLines } from "@/components/meeting/TranscriptPanel";
import { useCaptionCapture } from "@/components/meeting/useCaptionCapture";
import { shouldListen, speechCtor, transcriptState, transcriptText } from "@/lib/meeting/captions";
import { MeetingSession, ensureRealtimeAuth, fetchIceServers } from "@/lib/meeting/session";
import { KIND_LABEL, MEETING_ID, explain, meetingLink } from "@/lib/meeting/logic";
import { QUALITY_LABEL } from "@/lib/meeting/quality";
import { SHORTCUTS, actionFor } from "@/lib/meeting/shortcuts";
import { REACTIONS, arrange, galleryColumns, type Reaction, type View } from "@/lib/meeting/layout";
import { formatWhen, browserZone } from "@/lib/meeting/schedule";

interface Chat { message_id: number; sender_id: string; body: string; created_at: string }
type Flow = "prejoin" | "entering" | "waiting" | "joining" | "live" | "left";

export default function MeetingRoom() {
  const { id = "" } = useParams();
  const { client: supabase, db, myId, myName, isGuest, role: myRole } = useMeetingClient();
  const home = isGuest ? "/" : "/meetings";
  const valid = MEETING_ID.test(id);
  const st = useMeetingState(id, myId, valid && !!myId);
  const { meeting, members, admissions, hands, hostMuted, captions, consents, notes, recordings, recConsents, nameOf } = st;
  const polls = usePolls(id, myId, valid && !!myId);

  const [flow, setFlow] = useState<Flow>("prejoin");
  useAttendancePing(db, id, flow === "live");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [relay, setRelay] = useState(true);
  const [, force] = useState(0);
  const session = useRef<MeetingSession | null>(null);
  const pre = useRef<PreJoinResult | null>(null);
  const blur = useBackgroundBlur(() => session.current);
  const [chat, setChat] = useState<Chat[]>([]);
  const [panel, setPanel] = useState<"chat" | "people" | "transcript" | "recordings" | "polls" | null>("chat");
  const [showCc, setShowCc] = useState(true);
  const [makingNotes, setMakingNotes] = useState(false);
  const [draft, setDraft] = useState("");
  const [unread, setUnread] = useState(0);
  const [view, setView] = useState<View>("gallery");
  const [pinned, setPinned] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [showEmoji, setShowEmoji] = useState(false);
  const [floating, setFloating] = useState<{ key: number; emoji: Reaction; name: string; x: number }[]>([]);
  const room = useRef<HTMLDivElement>(null);
  const isHost = meeting?.host_id === myId;
  const mine = admissions.get(myId);
  // breakout rooms: the database says which room I am in; the call connects me to the people of that room only
  const bo = useBreakouts(id, flow === "live");
  const boRoom = myRoom(bo.open, bo.names, bo.assignments, myId);
  useEffect(() => { void session.current?.setRoom(boRoom); }, [boRoom, flow]);
  const [showBo, setShowBo] = useState(false);
  const boWasOpen = useRef<boolean | null>(null);
  useEffect(() => { if (!bo.loaded) return; if (boWasOpen.current !== null && boWasOpen.current !== bo.open) toast(bo.open ? "Breakout rooms are open." : "Breakout rooms are closed. Everyone is back in the main room."); boWasOpen.current = bo.open; }, [bo.open, bo.loaded]);
  const amHostMuted = hostMuted.has(myId);
  const raised = hands.findIndex((h) => h.user_id === myId);

  // the person's own place: out, or the meeting over, wherever they are
  const ended = meeting?.status === "ended";
  const out = mine === "removed" || mine === "denied";

  // chat history, and chat as it arrives: the sender is the database's word
  useEffect(() => {
    if (!valid || !myId || mine !== "admitted") return;
    let on = true; let ch: ReturnType<typeof supabase.channel> | null = null;
    void db.from("meeting_messages").select("message_id,sender_id,body,created_at").eq("meeting_id", id).order("message_id").then(({ data }: any) => { if (on) setChat(data ?? []); });
    void ensureRealtimeAuth(supabase).then(() => {
      if (!on) return;
      ch = supabase.channel(`meeting-chat:${id}`).on("postgres_changes" as any, { event: "INSERT", schema: "public", table: "meeting_messages", filter: `meeting_id=eq.${id}` }, (p: any) => {
        setChat((c) => (c.some((x) => x.message_id === p.new.message_id) ? c : [...c, p.new])); setUnread((n) => n + 1);
      }).subscribe();
    });
    return () => { on = false; if (ch) void supabase.removeChannel(ch); };
  }, [id, valid, myId, mine]);

  const startCall = useCallback(async () => {
    if (!myId || !pre.current) return;
    setFlow("joining"); setError(null);
    const ice = await fetchIceServers(supabase, id);
    setRelay(ice.relay); setNote(pre.current.note);
    const s = new MeetingSession({ client: supabase, meetingId: id, me: { id: myId, name: myName }, iceServers: ice.servers, local: pre.current.stream });
    s.subscribe(() => force((n) => n + 1));
    try {
      await s.join(); session.current = s;
      if (pre.current.muted) await s.setMuted(true);
      if (pre.current.cameraOff) await s.setCameraOff(true);
      blur.adopt(pre.current.blur); setFlow("live");
    } catch (e) { await s.leave(); pre.current?.blur?.effect.stop(); setError((e as Error).message); setFlow("prejoin"); }
  }, [id, myId, myName, blur.adopt]);

  const requestEntry = async (r: PreJoinResult) => {
    pre.current = r; setError(null); setFlow("entering");
    const { data, error: err } = await db.rpc("meeting_request_entry", { p_meeting: id });
    if (err) { setError(explain(err.message)); setFlow("prejoin"); r.stream?.getTracks().forEach((t) => t.stop()); return; }
    if (data === "admitted") await startCall(); else setFlow("waiting");
  };
  // let in while waiting: go straight into the call
  useEffect(() => { if (flow === "waiting" && mine === "admitted") void startCall(); }, [flow, mine, startCall]);

  // the database says I am out, or the meeting is over: leave the call at once
  useEffect(() => {
    if ((out || ended) && session.current) { void session.current.leave(); session.current = null; setFlow("left"); if (ended) toast("The host ended the meeting."); }
    if (out && flow === "waiting") { pre.current?.blur?.effect.stop(); pre.current?.stream?.getTracks().forEach((t) => t.stop()); pre.current?.blur?.raw.stop(); }
    if ((out || ended) && blur.isOn()) blur.dispose();
  }, [out, ended, flow]);
  useEffect(() => () => { void session.current?.leave(); }, []);

  // what the call must do about the database's word on who is out and who is muted
  const outIds = useMemo(() => [...admissions].filter(([u, s]) => u !== myId && (s === "removed" || s === "denied")).map(([u]) => u), [admissions, myId]);
  const mutedOthers = useMemo(() => [...hostMuted].filter((u) => u !== myId), [hostMuted, myId]);
  useEffect(() => { session.current?.setBlocked(outIds); }, [outIds, flow]);
  useEffect(() => { session.current?.setSilenced(mutedOthers); }, [mutedOthers, flow]);
  // the host muted me: my sound goes off (I can switch it back on myself, which tells the database)
  useEffect(() => { if (flow === "live" && amHostMuted && session.current && !session.current.muted) void session.current.setMuted(true); }, [amHostMuted, flow]);

  // reactions
  useEffect(() => {
    const s = session.current; if (flow !== "live" || !s) return;
    return s.onReactions((from, emoji) => {
      const key = Date.now() + Math.random();
      setFloating((f) => [...f.slice(-12), { key, emoji, name: from === myId ? "You" : nameOf(from), x: 10 + Math.random() * 70 }]);
      setTimeout(() => setFloating((f) => f.filter((x) => x.key !== key)), 3500);
    });
  }, [flow, myId, nameOf]);

  const s = session.current;
  const peers = s ? [...s.peers.values()] : [];
  const streams = useMemo(() => {
    const m: Record<string, MediaStream | null> = {};
    if (s) { m[myId] = s.hasMic && !s.muted ? s.localStream : null; for (const p of peers) m[p.userId] = p.stream; }
    return m;
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const active = useActiveSpeaker(flow === "live" ? streams : {});

  const toggleMute = useCallback(async () => {
    const ss = session.current; if (!ss || !ss.hasMic) return;
    if (ss.muted && amHostMuted) { const { error: err } = await db.rpc("meeting_unmute_self", { p_meeting: id }); if (err) return void toast.error(explain(err.message)); }
    await ss.setMuted(!ss.muted);
  }, [amHostMuted, id]);
  const toggleCamera = useCallback(async () => { const ss = session.current; if (ss?.hasCamera) await ss.setCameraOff(!ss.cameraOff); }, []);
  const toggleHand = useCallback(async () => { await db.rpc(raised >= 0 ? "meeting_lower_hand" : "meeting_raise_hand", { p_meeting: id }); }, [id, raised]);

  // ---- captions and the transcript: off unless the host turned it on (and, for a mentor and candidate meeting, everyone agreed)
  const tstate = useMemo(() => transcriptState(meeting, members.map((m) => m.user_id), consents, myId), [meeting, members, consents, myId]);
  const canListen = typeof window !== "undefined" && !!speechCtor(window as never);
  const micOn = !!session.current && session.current.hasMic && !session.current.muted;
  const cap = useCaptionCapture(id, shouldListen(tstate, flow === "live", micOn, canListen));
  const lines = useMemo(() => toLines(captions, nameOf), [captions, nameOf]);
  const makeNotes = async () => {
    setMakingNotes(true);
    const { error: err } = await supabase.functions.invoke("meeting-notes", { body: { meeting_id: id } });
    setMakingNotes(false);
    if (err) { const status = (err as { context?: Response }).context?.status; toast.error(status === 422 ? "There is not enough in the transcript to make notes yet." : status === 429 ? "Notes were made a moment ago. Try again in two minutes." : "Notes could not be made right now."); }
    else { toast.success("Notes are ready"); void st.reload(); }
  };
  const deleteTranscript = async () => { if (window.confirm("Delete the transcript and the notes for everyone? This cannot be undone.")) { const { error: err } = await db.rpc("meeting_delete_transcript", { p_meeting: id }); if (err) toast.error(explain(err.message)); else { toast.success("Deleted"); void st.reload(); } } };
  const download = () => { const url = URL.createObjectURL(new Blob([transcriptText(meeting?.title ?? "Meeting", lines, notes)], { type: "text/plain;charset=utf-8" })); const a = document.createElement("a"); a.href = url; a.download = "transcript.txt"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const emailNotes = async () => {
    const { data, error: err } = await supabase.functions.invoke("send-email", { body: { kind: "meeting_summary", meeting_id: id } });
    if (err) return void toast.error("The email could not be sent right now. The notes are saved on this page.");
    toast.success(`Notes emailed to ${(data as { sent?: number })?.sent ?? 0} people`);
  };
  // ---- recording: the host's browser records; everyone is told while it runs
  const readEnv = () => ({
    tiles: () => {
      const ss = session.current; const get = (testId: string) => room.current?.querySelector<HTMLVideoElement>(`[data-testid="${testId}-video"]`) ?? null; if (!ss) return [];
      return [{ id: myId, name: myName, video: get("tile-self"), showPicture: !ss.cameraOff && ss.hasCamera, sharing: ss.sharing }, ...[...ss.peers.values()].map((p) => ({ id: p.userId, name: p.name, video: get(`tile-${p.userId}`), showPicture: !p.cameraOff, sharing: p.sharing }))];
    },
    audio: () => {
      const ss = session.current; const m = new Map<string, MediaStream>(); if (!ss) return m;
      if (ss.localStream && ss.hasMic && !ss.muted) m.set(myId, ss.localStream);
      for (const p of ss.peers.values()) if (p.stream && !hostMuted.has(p.userId)) m.set(p.userId, p.stream);
      return m;
    },
  });
  const rec = useMeetingRecorder({ meetingId: id, isHost: !!meeting && meeting.host_id === myId, live: flow === "live", recording: !!meeting?.recording, recordingId: meeting?.recording_id ?? null, savedParts: recordings.find((r) => r.recording_id === meeting?.recording_id)?.parts ?? 0, env: readEnv() });
  const recAllAgreed = !meeting || meeting.kind !== "mentor_candidate" || members.every((m) => recConsents.some((c) => c.user_id === m.user_id && c.agreed));
  const myRecAgreed = recConsents.find((c) => c.user_id === myId)?.agreed ?? null;
  const myConsent = (agreed: boolean) => call("meeting_set_my_consent", { p_agreed: agreed });
  const toggleFullscreen = useCallback(async () => { if (document.fullscreenElement) await document.exitFullscreen(); else await room.current?.requestFullscreen?.(); }, []);
  const toggleView = useCallback(() => setView((v) => (v === "gallery" ? "speaker" : "gallery")), []);
  useEffect(() => { const h = () => setFullscreen(!!document.fullscreenElement); document.addEventListener("fullscreenchange", h); return () => document.removeEventListener("fullscreenchange", h); }, []);

  // keyboard shortcuts
  useEffect(() => {
    if (flow !== "live") return;
    const onKey = (e: KeyboardEvent) => {
      const a = actionFor(e as unknown as Parameters<typeof actionFor>[0]); if (!a) return;
      e.preventDefault();
      if (a === "mute") void toggleMute(); else if (a === "camera") void toggleCamera(); else if (a === "hand") void toggleHand(); else if (a === "blur") blur.toggle(); else if (a === "fullscreen") void toggleFullscreen(); else if (a === "view") toggleView();
    };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, [flow, toggleMute, toggleCamera, toggleHand, toggleFullscreen, toggleView]);
  useEffect(() => { if (panel === "chat") setUnread(0); }, [panel, chat.length]);

  const leave = async () => { if (rec.running()) await rec.finish(true); const ending = session.current; session.current = null; setFlow("left"); await ending?.leave(); blur.dispose(); };      // the screen answers at once; the connections close behind it
  const call = async (fn: string, args: Record<string, unknown>, ok?: string) => { const { data, error: err } = await db.rpc(fn, { p_meeting: id, ...args }); if (err) toast.error(explain(err.message)); else if (ok) toast.success(ok); return data; };
  const endForAll = async () => { if (rec.running()) await rec.finish(true); const { error: err } = await db.rpc("meeting_end", { p_meeting: id }); if (err) toast.error(explain(err.message)); else void supabase.functions.invoke("meeting-wrapup", { body: { meeting_id: id } }); };      // the notes start at once; the schedule would do it within minutes anyway
  const send = async () => { const body = draft.trim(); if (!body) return; setDraft(""); const { error: err } = await db.rpc("meeting_post_message", { p_meeting: id, p_body: body }); if (err) { toast.error(explain(err.message)); setDraft(body); } };
  const share = async () => { try { session.current?.sharing ? await session.current.stopShare() : await session.current?.startShare(); } catch { /* the person closed the picker */ } };

  const waitingList = members.filter((m) => admissions.get(m.user_id) === "waiting");

  // ---- screens before and after the call
  if (!valid || (st.loaded && !meeting)) return <Centered title="This meeting is not available"><p>It may not exist, or you may not be invited. Ask the person who started it to invite you.</p><Link className="underline" to={home}>Your meetings</Link></Centered>;
  if (!st.loaded || !meeting) return <Centered>Opening the meeting…</Centered>;
  if (mine === "removed") return <Centered title="You were removed from this meeting"><p>The host removed you, so you cannot come back in.</p><Link className="underline" to={home}>Your meetings</Link></Centered>;
  if (mine === "denied") return <Centered title="The host did not let you in"><Link className="underline" to={home}>Your meetings</Link></Centered>;
  if (ended) return (
    <Centered title="This meeting has ended">
      {meeting.transcribe && !notes && (meeting.wrapup_status === "pending" || meeting.wrapup_status === "working") && <p data-testid="wrapup-working" className="text-sm text-slate-300">The notes are being made. This page updates by itself.</p>}
      {meeting.wrapup_status === "failed" && !notes && <p data-testid="wrapup-failed" className="text-sm text-amber-200">The notes could not be made yet. They will be tried again shortly{isHost ? ", or you can make them yourself below" : ""}.</p>}
      {meeting.wrapup_posted_at && <p data-testid="wrapup-posted" className="text-sm text-slate-300">The notes were posted to the Board forum.{meeting.kind === "board" && <> <Link className="underline" to="/board-forum">Open the forum</Link></>}</p>}
      {isHost && notes && <button data-testid="notes-email" className="rounded bg-slate-700 px-3 py-1 text-xs" onClick={emailNotes}>{meeting.wrapup_emailed_at ? "Email the notes to the attendees again" : "Email the notes to the attendees"}</button>}
      {!isGuest && polls.polls.length > 0 && <div className="w-full max-w-2xl rounded bg-white p-1 text-left text-slate-900" data-testid="ended-polls"><PollsPanel tone="light" state={polls} isHost={isHost} kind={meeting.kind} canVote={false} meetingOpen={false} /></div>}
      {!isGuest && recordings.length > 0 && <div className="w-full max-w-2xl rounded bg-white p-1 text-left text-slate-900" data-testid="ended-recordings"><RecordingsPanel tone="light" recordings={recordings} isHost={isHost} onChanged={() => void st.reload()} /></div>}
      {!isGuest && (lines.length > 0 || notes) && <div className="w-full max-w-2xl rounded bg-white p-1 text-left text-slate-900" data-testid="ended-transcript"><TranscriptPanel tone="light" lines={lines} notes={notes} isHost={isHost} busy={makingNotes} onMakeNotes={makeNotes} onDelete={deleteTranscript} onDownload={download} empty="" /></div>}
      <Link className="underline" to={home}>Your meetings</Link>
    </Centered>);
  if (flow === "left") return <Centered title="You left the meeting"><div className="flex gap-4"><button className="underline" onClick={() => { setFlow("prejoin"); }}>Rejoin</button><Link className="underline" to={home}>Your meetings</Link></div></Centered>;
  if (flow === "waiting") return (
    <Centered title={meeting.title}>
      <p data-testid="waiting-room" className="text-lg">Waiting for the host to let you in…</p>
      <p className="text-sm text-slate-300">Your camera and microphone stay off until you are let in. You can close this page; come back to the same link.</p>
      <button className="underline" onClick={() => { pre.current?.blur?.effect.stop(); pre.current?.stream?.getTracks().forEach((t) => t.stop()); pre.current?.blur?.raw.stop(); setFlow("prejoin"); }}>Cancel</button>
    </Centered>);
  if (flow === "prejoin" || flow === "entering") {
    const when = meeting.starts_at ? formatWhen(meeting.starts_at, browserZone(), meeting.timezone) : null;
    return <PreJoin title={meeting.title} subtitle={when} busy={flow === "entering"} error={error} joinLabel={meeting.host_id === myId ? "Start the meeting" : meeting.waiting_room ? "Ask to join" : "Join the meeting"} onJoin={requestEntry} />;
  }
  if (flow === "joining") return <Centered>Joining…</Centered>;

  // ---- the call
  const tiles = [{ id: myId, self: true, sharing: s?.sharing }, ...peers.map((p) => ({ id: p.userId, sharing: p.sharing }))];
  const layout = arrange(tiles, { view, pinned, active });
  const handOf = (uid: string) => { const i = hands.findIndex((h) => h.user_id === uid); return i >= 0 ? i + 1 : null; };
  const tile = (t: { id: string; self?: boolean }, large = false) => {
    if (t.self) return <VideoTile key={t.id} large={large} id={t.id} testId="tile-self" self name={myName} stream={s?.sharing ? s.screenStream : s?.localStream ?? null} muted={!!s?.muted || !s?.hasMic} hostMuted={amHostMuted && !!s?.muted}
      cameraOff={!!s?.cameraOff || !s?.hasCamera} sharing={s?.sharing} hand={handOf(myId)} speaking={active === myId} pinned={pinned === myId} onPin={(i) => setPinned(pinned === i ? null : i)} />;
    const p = s!.peers.get(t.id)!;
    return <VideoTile key={t.id} large={large} id={t.id} testId={`tile-${t.id}`} name={p.name} stream={p.stream} muted={p.muted || hostMuted.has(t.id)} hostMuted={hostMuted.has(t.id)} cameraOff={p.cameraOff} sharing={p.sharing}
      hand={handOf(t.id)} speaking={active === t.id} pinned={pinned === t.id} onPin={(i) => setPinned(pinned === i ? null : i)} quality={p.quality} connection={p.connection} />;
  };
  const overall = s?.overall ?? "good";

  return (
    <div ref={room} className="relative flex h-screen flex-col bg-slate-950 text-white" data-testid="meeting-room">
      <header className="flex flex-wrap items-center gap-3 border-b border-white/10 px-4 py-2 text-sm">
        <span className="font-semibold">{meeting.title}</span><span className="text-slate-400">{KIND_LABEL[meeting.kind]}</span>
        {meeting.locked && <span data-testid="locked-badge" className="flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-xs text-amber-200"><Lock className="h-3 w-3" />Locked</span>}
        <span data-testid="quality" data-level={overall} title={QUALITY_LABEL[overall]} className="flex items-center gap-1.5 text-xs text-slate-300"><span className={`h-2 w-2 rounded-full ${overall === "good" ? "bg-emerald-400" : overall === "fair" ? "bg-yellow-400" : overall === "poor" ? "bg-orange-500" : "bg-red-500"}`} />{QUALITY_LABEL[overall]}</span>
        {!isGuest && <button className="ml-auto flex items-center gap-1 text-slate-300 hover:text-white" onClick={() => { void navigator.clipboard?.writeText(meetingLink(window.location.origin, id)); toast("Link copied"); }}><Copy className="h-4 w-4" />Copy link</button>}
      </header>
      {note && <p className="bg-amber-500/15 px-4 py-1 text-xs text-amber-200" data-testid="meeting-note">{note}</p>}
      <BreakoutBanner meetingId={id} me={myId} state={bo} />
      {isHost && showBo && <BreakoutPanel meetingId={id} hostId={myId} state={bo} people={members.filter((m) => admissions.get(m.user_id) === "admitted").map((m) => ({ user_id: m.user_id, name: m.user_id === myId ? myName : m.name }))} onClose={() => setShowBo(false)} />}
      <PollBar poll={polls.polls.find((p) => p.status === "open")} voted={!!polls.mine.get(polls.polls.find((p) => p.status === "open")?.poll_id ?? "")?.length} panelOpen={panel === "polls"} onOpen={() => setPanel("polls")} />
      {blur.slow && <p className="bg-amber-500/15 px-4 py-1 text-xs text-amber-200" data-testid="blur-slow">Your computer is finding the blur hard to keep up with. If the picture looks jerky, turn the blur off.</p>}
      {!relay && <p className="bg-amber-500/15 px-4 py-1 text-xs text-amber-200" data-testid="meeting-no-relay">The relay service did not answer, so the call may not connect on strict networks.</p>}
      {isHost && waitingList.length > 0 && (
        <div data-testid="waiting-banner" className="space-y-1 border-b border-amber-400/30 bg-amber-500/15 px-4 py-2 text-sm">
          {waitingList.map((m) => <div key={m.user_id} className="flex items-center gap-3"><span><strong>{m.name}</strong> is waiting to join</span>
            <button data-testid={`admit-${m.user_id}`} className="rounded bg-emerald-600 px-3 py-1 text-xs font-semibold" onClick={() => call("meeting_admit", { p_user: m.user_id })}>Admit</button>
            <button data-testid={`deny-${m.user_id}`} className="rounded bg-slate-700 px-3 py-1 text-xs font-semibold" onClick={() => call("meeting_deny", { p_user: m.user_id })}>Deny</button></div>)}
        </div>)}
      {meeting.recording && (
        <div data-testid="recording-banner" className="flex flex-wrap items-center gap-3 border-b border-red-400/30 bg-red-500/15 px-4 py-1.5 text-xs text-red-100">
          <span className="flex items-center gap-1 font-semibold"><Circle className="h-3 w-3 animate-pulse fill-red-500 text-red-500" />This meeting is being recorded.</span>
          {!isHost && <span>The recording is kept for the people in this meeting{isGuest ? "" : " (you can watch it afterwards)"}. If you do not agree, leave the meeting.</span>}
          {meeting.kind === "mentor_candidate" && !isGuest && myRecAgreed === true && <button data-testid="rec-consent-withdraw" className="rounded bg-slate-700 px-2 py-0.5 font-semibold" onClick={() => call("meeting_set_recording_consent", { p_agreed: false })}>Stop agreeing (this stops the recording)</button>}
        </div>)}
      {meeting.transcribe && (
        <div data-testid="transcript-banner" data-active={tstate.active ? "true" : "false"} className="flex flex-wrap items-center gap-3 border-b border-sky-400/30 bg-sky-500/15 px-4 py-1.5 text-xs text-sky-100">
          {tstate.active
            ? <span><strong>Captions and a transcript are on.</strong> Your words are taken down under your name{canListen ? "" : " (this browser cannot do it; use Chrome or Edge to be included)"}. Only people in this meeting can read them.</span>
            : <span><strong>Waiting for everyone to agree</strong> to captions and a transcript ({tstate.waitingFor.length} still to say yes).</span>}
          {meeting.kind === "mentor_candidate" && tstate.mine !== true && <><button data-testid="consent-yes" className="rounded bg-emerald-600 px-2 py-0.5 font-semibold" onClick={() => myConsent(true)}>I agree</button><button data-testid="consent-no" className="rounded bg-slate-700 px-2 py-0.5 font-semibold" onClick={() => myConsent(false)}>No</button></>}
          {meeting.kind === "mentor_candidate" && tstate.mine === true && <button data-testid="consent-withdraw" className="rounded bg-slate-700 px-2 py-0.5 font-semibold" onClick={() => myConsent(false)}>Stop agreeing</button>}
          {meeting.kind !== "mentor_candidate" && tstate.mine !== false && <button data-testid="consent-optout" className="rounded bg-slate-700 px-2 py-0.5 font-semibold" onClick={() => myConsent(false)}>Do not take my words down</button>}
          {meeting.kind !== "mentor_candidate" && tstate.mine === false && <button data-testid="consent-optin" className="rounded bg-slate-700 px-2 py-0.5 font-semibold" onClick={() => myConsent(true)}>Take my words down again</button>}
          {cap.state === "blocked" && <span className="text-amber-200">The browser is not allowed to use your microphone for captions.</span>}
        </div>)}
      <div className="relative flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col gap-3 p-3" data-testid="meeting-grid" data-view={view}>
          {layout.main ? (
            <>
              <div className="min-h-0 flex-1" data-testid="speaker-main">{tile(layout.main, true)}</div>
              <div className="grid shrink-0 auto-cols-[12rem] grid-flow-col gap-2 overflow-x-auto" data-testid="speaker-strip">{layout.strip.map((t) => tile(t))}</div>
            </>
          ) : (
            <div className="grid min-h-0 flex-1 auto-rows-fr content-center gap-3" style={{ gridTemplateColumns: `repeat(${galleryColumns(tiles.length)}, minmax(0, 1fr))` }}>{tiles.map((t) => tile(t))}</div>
          )}
        </main>
        {tstate.active && showCc && (lines.length > 0 || cap.interim) && (
          <div data-testid="captions-overlay" aria-live="polite" className="pointer-events-none absolute inset-x-0 bottom-3 mx-auto flex max-w-3xl flex-col items-center gap-1 px-4">
            {lines.slice(-2).map((l) => <p key={l.id} className="rounded bg-black/70 px-3 py-1 text-center text-sm"><strong>{l.speaker}:</strong> {l.text}</p>)}
            {cap.interim && <p className="rounded bg-black/50 px-3 py-1 text-center text-sm italic text-slate-200">{cap.interim}</p>}
          </div>)}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 top-0 overflow-hidden" aria-live="polite">
          {floating.map((f) => <div key={f.key} data-testid="reaction" className="absolute bottom-4 animate-[floatup_3.5s_ease-out_forwards] text-center" style={{ left: `${f.x}%` }}><div className="text-4xl">{f.emoji}</div><div className="text-[10px] text-white/80">{f.name}</div></div>)}
        </div>
        {panel && (
          <aside className="flex w-80 shrink-0 flex-col border-l border-white/10 bg-slate-900" data-testid={`panel-${panel}`}>
            {panel === "polls" ? (
              <PollsPanel state={polls} isHost={isHost} kind={meeting.kind} canVote={mine === "admitted"} meetingOpen={!ended} />
            ) : panel === "recordings" ? (
              <RecordingsPanel recordings={recordings} isHost={isHost} onChanged={() => void st.reload()} />
            ) : panel === "transcript" ? (
              <TranscriptPanel lines={lines} notes={notes} isHost={isHost} busy={makingNotes} onMakeNotes={makeNotes} onDelete={deleteTranscript} onDownload={download} empty={meeting.transcribe ? "Nothing said yet." : "The transcript is off. The host can turn it on from the People panel."} />
            ) : panel === "people" ? (
              <div className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
                {meeting.kind === "mentor_candidate" && !isGuest && (
                  <div data-testid="rec-consent" className="space-y-1 border-b border-white/10 pb-3"><strong>Recording</strong>
                    <p className="text-xs text-slate-400">A recording needs both of you to agree. {recAllAgreed ? "You have both agreed." : `Waiting for: ${members.filter((m) => !recConsents.some((c) => c.user_id === m.user_id && c.agreed)).map((m) => (m.user_id === myId ? "you" : m.name)).join(", ")}.`}</p>
                    <div className="flex gap-2"><button data-testid="rec-consent-yes" disabled={myRecAgreed === true} className="rounded bg-emerald-700 px-2 py-1 text-xs disabled:opacity-50" onClick={() => call("meeting_set_recording_consent", { p_agreed: true })}>I agree to recording</button><button data-testid="rec-consent-no" disabled={myRecAgreed === false} className="rounded bg-slate-700 px-2 py-1 text-xs disabled:opacity-50" onClick={() => call("meeting_set_recording_consent", { p_agreed: false })}>I do not agree</button></div>
                  </div>)}
                {isHost && meeting.kind === "open" && <GuestLinkControls meetingId={id} />}
                {isHost && (
                  <div className="flex flex-wrap gap-2 border-b border-white/10 pb-3">
                    <button data-testid="mute-all" className="rounded bg-slate-700 px-2 py-1 text-xs" onClick={async () => { const n = await call("meeting_mute_all", {}); if (typeof n === "number") toast(`${n} muted`); }}>Mute everyone</button>
                    <button data-testid="lock-toggle" className="flex items-center gap-1 rounded bg-slate-700 px-2 py-1 text-xs" onClick={() => call("meeting_set_locked", { p_locked: !meeting.locked })}>{meeting.locked ? <LockOpen className="h-3 w-3" /> : <Lock className="h-3 w-3" />}{meeting.locked ? "Unlock the room" : "Lock the room"}</button>
                    <button data-testid="transcript-toggle" className="rounded bg-slate-700 px-2 py-1 text-xs" onClick={() => call("meeting_set_transcription", { p_on: !meeting.transcribe })}>{meeting.transcribe ? "Turn captions and transcript off" : "Turn on captions and transcript"}</button>
                    <button data-testid="waiting-room-toggle" className="rounded bg-slate-700 px-2 py-1 text-xs" onClick={() => call("meeting_set_waiting_room", { p_on: !meeting.waiting_room })}>{meeting.waiting_room ? "Turn waiting room off" : "Turn waiting room on"}</button>
                  </div>)}
                {hands.length > 0 && <div data-testid="hand-queue"><h3 className="mb-1 text-xs uppercase tracking-wide text-slate-400">Hands up, in order</h3><ol className="list-decimal space-y-1 pl-5">{hands.map((h) => <li key={h.user_id} className="flex items-center gap-2">{h.user_id === myId ? "You" : nameOf(h.user_id)}{isHost && <button className="ml-auto text-xs underline" onClick={() => call("meeting_lower_hand", { p_user: h.user_id })}>Lower</button>}</li>)}</ol></div>}
                <ul className="space-y-2" data-testid="people-list">
                  {members.map((m) => {
                    const a = admissions.get(m.user_id); const here = m.user_id === myId || s?.peers.has(m.user_id);
                    return (
                      <li key={m.user_id} data-testid={`person-${m.user_id}`} className="flex flex-wrap items-center gap-2">
                        <span className={`h-2 w-2 rounded-full ${here ? "bg-emerald-400" : a === "waiting" ? "bg-amber-400" : "bg-slate-600"}`} />
                        <span>{m.user_id === myId ? `${m.name} (you)` : m.name}</span>{m.member_role === "host" && <span className="text-xs text-slate-400">host</span>}
                        {hostMuted.has(m.user_id) && <MicOff className="h-3 w-3 text-red-400" aria-label="Muted by the host" />}
                        <span className="ml-auto text-xs text-slate-400">{here ? "here" : a === "waiting" ? "waiting" : a === "removed" ? "removed" : a === "denied" ? "not let in" : "not here"}</span>
                        {isHost && m.user_id !== myId && a === "admitted" && (
                          <span className="flex w-full gap-2 pl-4">
                            <button data-testid={`mute-${m.user_id}`} className="rounded bg-slate-700 px-2 py-0.5 text-xs" disabled={hostMuted.has(m.user_id)} onClick={() => call("meeting_mute", { p_user: m.user_id })}>{hostMuted.has(m.user_id) ? "Muted" : "Mute"}</button>
                            <button data-testid={`remove-${m.user_id}`} className="rounded bg-red-700 px-2 py-0.5 text-xs" onClick={() => { if (window.confirm(`Remove ${m.name} from the meeting? They will not be able to come back.`)) void call("meeting_remove", { p_user: m.user_id }, "Removed"); }}>Remove</button>
                          </span>)}
                      </li>);
                  })}
                </ul>
              </div>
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
        {showKeys && (
          <div data-testid="shortcut-help" role="dialog" aria-label="Keyboard shortcuts" className="absolute bottom-3 left-3 w-64 rounded-lg border border-white/10 bg-slate-900 p-3 text-sm shadow-xl">
            <h3 className="mb-2 font-semibold">Keyboard shortcuts</h3>
            <ul className="space-y-1">{SHORTCUTS.map((k) => <li key={k.key} className="flex items-center gap-2"><kbd className="rounded bg-slate-700 px-1.5 text-xs uppercase">{k.key}</kbd>{k.label}</li>)}</ul>
          </div>)}
      </div>
      <footer className="flex flex-wrap items-center justify-center gap-2 border-t border-white/10 p-3">
        <Ctl testId="ctl-mic" label={s?.muted ? (amHostMuted ? "Unmute (the host muted you)" : "Unmute (M)") : "Mute (M)"} off={!!s?.muted || !s?.hasMic} disabled={!s?.hasMic} onClick={toggleMute}>{s?.muted || !s?.hasMic ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}</Ctl>
        <Ctl testId="ctl-camera" label={s?.cameraOff ? "Camera on (V)" : "Camera off (V)"} off={!!s?.cameraOff || !s?.hasCamera} disabled={!s?.hasCamera} onClick={toggleCamera}>{s?.cameraOff || !s?.hasCamera ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}</Ctl>
        <Ctl testId="ctl-blur" label={blur.state === "on" ? "Turn the background blur off (B)" : blur.state === "loading" ? "Getting the blur ready…" : "Blur my background (B)"} off={false} active={blur.state === "on"} disabled={!s?.hasCamera || blur.state === "loading"} onClick={blur.toggle}><Aperture className="h-5 w-5" /></Ctl>
        {blur.state === "on" && <select data-testid="blur-level" aria-label="Blur strength" value={blur.level} onChange={(e) => blur.changeLevel(e.target.value as "light" | "strong")} className="rounded bg-slate-700 px-1 py-1 text-xs">{LEVELS.map((l) => <option key={l} value={l}>{l === "light" ? "Light" : "Strong"}</option>)}</select>}
        <Ctl testId="ctl-share" label={s?.sharing ? "Stop sharing" : "Share screen"} off={false} active={!!s?.sharing} onClick={share}><MonitorUp className="h-5 w-5" /></Ctl>
        <Ctl testId="ctl-hand" label={raised >= 0 ? "Lower your hand (H)" : "Raise your hand (H)"} off={false} active={raised >= 0} onClick={toggleHand}><Hand className="h-5 w-5" /></Ctl>
        <div className="relative">
          <Ctl testId="ctl-react" label="Reactions" off={false} active={showEmoji} onClick={() => setShowEmoji((v) => !v)}><SmilePlus className="h-5 w-5" /></Ctl>
          {showEmoji && <div data-testid="emoji-picker" className="absolute bottom-14 left-1/2 flex -translate-x-1/2 gap-1 rounded-full border border-white/10 bg-slate-800 p-2 shadow-xl">{REACTIONS.map((r) => <button key={r} data-testid={`emoji-${r}`} aria-label={`React ${r}`} className="text-2xl hover:scale-125" onClick={() => { s?.sendReaction(r); setShowEmoji(false); }}>{r}</button>)}</div>}
        </div>
        <Ctl testId="ctl-view" label={view === "gallery" ? "Speaker view (G)" : "Gallery view (G)"} off={false} active={view === "speaker"} onClick={toggleView}>{view === "gallery" ? <Presentation className="h-5 w-5" /> : <LayoutGrid className="h-5 w-5" />}</Ctl>
        <Ctl testId="ctl-fullscreen" label={fullscreen ? "Exit full screen (F)" : "Full screen (F)"} off={false} active={fullscreen} onClick={toggleFullscreen}>{fullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}</Ctl>
        <Ctl testId="ctl-polls" label="Polls" off={false} active={panel === "polls"} onClick={() => setPanel(panel === "polls" ? null : "polls")}><span className="relative"><BarChart3 className="h-5 w-5" />{polls.polls.some((p) => p.status === "open") && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-indigo-400" />}</span></Ctl>
        <Ctl testId="ctl-chat" label="Chat" off={false} active={panel === "chat"} onClick={() => setPanel(panel === "chat" ? null : "chat")}><span className="relative"><MessageSquare className="h-5 w-5" />{unread > 0 && panel !== "chat" && <span data-testid="chat-unread" className="absolute -right-2 -top-2 rounded-full bg-red-500 px-1 text-[10px]">{unread}</span>}</span></Ctl>
        <Ctl testId="ctl-cc" label={showCc ? "Hide captions" : "Show captions"} off={false} active={showCc && tstate.active} onClick={() => setShowCc((v) => !v)}><Captions className="h-5 w-5" /></Ctl>
        {isHost && <Ctl testId="ctl-record" label={rec.state === "recording" ? "Stop recording" : meeting.kind === "mentor_candidate" && !recAllAgreed ? "Recording needs everyone's agreement" : "Record the meeting"} off={false} active={rec.state === "recording"} disabled={rec.state === "starting" || rec.state === "stopping" || (rec.state === "off" && !recAllAgreed)} onClick={() => (rec.state === "recording" ? void rec.stop() : void rec.start())}><Circle className={`h-5 w-5 ${rec.state === "recording" ? "fill-red-500 text-red-500" : ""}`} /></Ctl>}
        {!isGuest && (recordings.length > 0 || isHost) && <Ctl testId="ctl-recordings" label="Recordings" off={false} active={panel === "recordings"} onClick={() => setPanel(panel === "recordings" ? null : "recordings")}><Film className="h-5 w-5" /></Ctl>}
        {!isGuest && <Ctl testId="ctl-transcript" label="Transcript and notes" off={false} active={panel === "transcript"} onClick={() => setPanel(panel === "transcript" ? null : "transcript")}><FileText className="h-5 w-5" /></Ctl>}
        <Ctl testId="ctl-people" label="People" off={false} active={panel === "people"} onClick={() => setPanel(panel === "people" ? null : "people")}><span className="relative"><Users className="h-5 w-5" />{isHost && waitingList.length > 0 && <span data-testid="waiting-count" className="absolute -right-2 -top-2 rounded-full bg-amber-500 px-1 text-[10px] text-black">{waitingList.length}</span>}</span></Ctl>
        {isHost && <Ctl testId="ctl-breakouts" label="Breakout rooms" off={false} active={showBo || bo.open} onClick={() => setShowBo((v) => !v)}><DoorOpen className="h-5 w-5" /></Ctl>}
        <Ctl testId="ctl-keys" label="Keyboard shortcuts" off={false} active={showKeys} onClick={() => setShowKeys((v) => !v)}><Keyboard className="h-5 w-5" /></Ctl>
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

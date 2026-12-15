/**
 * A live call. Everyone in a meeting is connected to everyone else directly (up to six people), through the relay servers when a network will not allow a direct path.
 * The two sides find each other and trade connection details on a private realtime channel named meeting:<id>; that channel only lets members of an open meeting in (database policy),
 * so a person who is not invited cannot join the call or hear its signalling. Who is on the call comes from the channel's presence.
 * Connection set-up follows the "perfect negotiation" pattern, so two people joining at the same moment do not deadlock.
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { isPolite, peersFromPresence, sameRoom, type PresenceMeta } from "./logic";
import { classify, newTracker, planFor, readStats, sizeBucket, step, worst, type Plan, type Quality, type Tracker } from "./quality";
import { isReaction, type Reaction } from "./layout";

/** make sure the realtime connection speaks as the signed-in person before a channel is opened (otherwise it can still be using the public key, and the channel rules, which are about people, let nobody in) */
export async function ensureRealtimeAuth(client: SupabaseClient) {
  try {
    const { data } = await client.auth.getSession();
    if (data.session?.access_token) client.realtime.setAuth(data.session.access_token);
  } catch {
    await client.realtime.setAuth();           // a guest's client carries its own pass instead of a session
  }
}

export interface PeerState { userId: string; name: string; stream: MediaStream | null; connection: RTCPeerConnectionState | "new"; muted: boolean; cameraOff: boolean; sharing: boolean; quality: Quality }
interface Signal { from: string; to: string; /** the sender's join id, and when they joined (to tell a newer connection from an older one) */ sid?: string; at?: number; description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }

export interface SessionOptions {
  client: SupabaseClient; meetingId: string; me: { id: string; name: string }; iceServers: RTCIceServer[];
  /** the person's camera and microphone, or null to take part without sending anything */
  local: MediaStream | null;
}

export const GRACE_MS = 4000;
class PeerLink {
  readonly pc: RTCPeerConnection;
  private makingOffer = false; private ignoreOffer = false; private readonly polite: boolean;
  constructor(private s: MeetingSession, readonly peerId: string, readonly peerSid: string, iceServers: RTCIceServer[], local: MediaStream | null) {
    this.polite = isPolite(s.me.id, peerId);
    this.pc = new RTCPeerConnection({ iceServers });
    this.pc.ontrack = (e) => s.onRemoteTrack(peerId, e.streams[0] ?? new MediaStream([e.track]));
    this.pc.onconnectionstatechange = () => s.onConnection(peerId, this.pc.connectionState);
    this.pc.oniceconnectionstatechange = () => { if (this.pc.iceConnectionState === "failed") this.pc.restartIce(); };
    this.pc.onicecandidate = (e) => { if (e.candidate) s.signal({ from: s.me.id, sid: s.sid, at: s.joinedAtMs, to: peerId, candidate: e.candidate.toJSON() }); };
    // Both sides offering at the same moment makes a collision that browsers sometimes cannot recover from (the connection never starts). So the side that yields on a collision waits to be offered to,
    // and only offers itself if nothing has come after a few seconds; every later change is offered at once.
    this.pc.onnegotiationneeded = () => {
      if (this.polite && !this.pc.remoteDescription && !this.graceOver) {
        if (!this.graceTimer) this.graceTimer = setTimeout(() => { this.graceOver = true; this.graceTimer = null; if (!this.pc.remoteDescription) void this.offer(); }, GRACE_MS);
        return;
      }
      void this.offer();
    };
    if (local && local.getTracks().length) for (const t of local.getTracks()) this.pc.addTrack(t, local);
    else { this.pc.addTransceiver("audio", { direction: "recvonly" }); this.pc.addTransceiver("video", { direction: "recvonly" }); }
  }
  private graceTimer: ReturnType<typeof setTimeout> | null = null; private graceOver = false;
  private async offer() {
    try { this.makingOffer = true; await this.pc.setLocalDescription(); this.s.signal({ from: this.s.me.id, sid: this.s.sid, at: this.s.joinedAtMs, to: this.peerId, description: this.pc.localDescription!.toJSON() }); }
    catch { /* the next negotiation will try again */ } finally { this.makingOffer = false; }
  }
  /** messages from this person are handled one at a time, in the order they came: a candidate for a connection must not race the offer it belongs to */
  private queue: Promise<void> = Promise.resolve();
  private early: RTCIceCandidateInit[] = [];
  handle(sig: Signal): Promise<void> { this.queue = this.queue.then(() => this.process(sig)); return this.queue; }
  private async process(sig: Signal) {
    const { description, candidate } = sig;
    try {
      if (description) {
        const collision = description.type === "offer" && (this.makingOffer || this.pc.signalingState !== "stable");
        this.ignoreOffer = !this.polite && collision;
        if (this.ignoreOffer) return;
        await this.pc.setRemoteDescription(description);
        for (const c of this.early.splice(0)) { try { await this.pc.addIceCandidate(c); } catch { /* one candidate that does not fit is not the call */ } }
        if (description.type === "offer") { await this.pc.setLocalDescription(); this.s.signal({ from: this.s.me.id, sid: this.s.sid, at: this.s.joinedAtMs, to: this.peerId, description: this.pc.localDescription!.toJSON() }); }
      } else if (candidate) {
        if (this.ignoreOffer) return;
        if (!this.pc.remoteDescription) { if (this.early.length < 64) this.early.push(candidate); return; }     // their offer has not been taken yet: hold it
        try { await this.pc.addIceCandidate(candidate); } catch { /* a late candidate for a connection that has moved on */ }
      }
    } catch { /* a bad or late message from one person must not stop the call */ }
  }
  /** a reading of how this connection is doing */
  async stats() { try { return readStats(await this.pc.getStats()); } catch { return null; } }
  /** how much video to send to this person: a ceiling on the bit rate, a smaller picture, fewer frames, or none when the connection cannot carry it */
  async applyPlan(plan: Plan) {
    for (const sender of this.pc.getSenders()) {
      if (sender.track?.kind !== "video") continue;
      try {
        const p = sender.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        const e = p.encodings[0] as RTCRtpEncodingParameters & { maxFramerate?: number };
        e.active = plan.videoOn;
        if (plan.videoOn) { e.maxBitrate = plan.maxBitrate; e.scaleResolutionDownBy = Math.max(1, plan.scaleDown); e.maxFramerate = plan.maxFps; }
        await sender.setParameters(p);
      } catch { /* a browser that will not take the change keeps sending as it was */ }
    }
  }
  /** send this track instead of the one being sent (screen share on and off) */
  async replaceAudio(track: MediaStreamTrack | null) {
    const sender = this.pc.getSenders().find((x) => x.track?.kind === "audio") ?? this.pc.getTransceivers().find((t) => t.receiver.track.kind === "audio")?.sender;
    if (sender) await sender.replaceTrack(track);
  }
  async replaceVideo(track: MediaStreamTrack | null) {
    const sender = this.pc.getSenders().find((x) => x.track?.kind === "video") ?? this.pc.getTransceivers().find((t) => t.receiver.track.kind === "video")?.sender;
    if (sender) await sender.replaceTrack(track);
  }
  close() { if (this.graceTimer) clearTimeout(this.graceTimer); this.pc.ontrack = this.pc.onicecandidate = this.pc.onnegotiationneeded = this.pc.onconnectionstatechange = null; this.pc.close(); }
}

export class MeetingSession {
  readonly me: SessionOptions["me"];
  readonly peers = new Map<string, PeerState>();
  muted = false; cameraOff = false; sharing = false;
  version = 0;
  private links = new Map<string, PeerLink>();
  /** each person's current join id as the channel's presence last said it (the authority on which connection is the live one) */
  private currentSid = new Map<string, { sid: string; at: number }>();
  /** people the database says are no longer in this meeting (removed, or never let in): no connection to them, and nothing they send is heard */
  private blocked = new Set<string>();
  /** the breakout room I am in (null: the main room), and the room each other person says they are in */
  private room: number | null = null;
  private roomOf = new Map<string, number | null>();
  /** people the host has muted: their sound is switched off on this side (the host can mute but never unmute) */
  private silenced = new Set<string>();
  private trackers = new Map<string, Tracker>();
  private monitor: ReturnType<typeof setInterval> | null = null;
  private appliedPlan: Quality | null = null;
  private appliedKey = "";
  private reactionListeners = new Set<(from: string, emoji: Reaction) => void>();
  /** the worst connection among the people we send to */
  overall: Quality = "good";
  private channel: RealtimeChannel | null = null;
  private listeners = new Set<() => void>();
  private screen: MediaStream | null = null;
  readonly sid = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  private readonly joinedAt = Date.now();
  get joinedAtMs() { return this.joinedAt; }
  private left = false;

  constructor(private o: SessionOptions) { this.me = o.me; }

  get localStream() { return this.o.local; }
  get hasCamera() { return !!this.o.local?.getVideoTracks().length; }
  get hasMic() { return !!this.o.local?.getAudioTracks().length; }
  get screenStream() { return this.screen; }
  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private bump() { this.version++; for (const l of this.listeners) l(); }
  private meta(): PresenceMeta { return { userId: this.me.id, sid: this.sid, name: this.me.name, muted: this.muted || !this.hasMic, cameraOff: this.cameraOff || !this.hasCamera, sharing: this.sharing, joinedAt: this.joinedAt, room: this.room }; }

  signal(s: Signal) { void this.channel?.send({ type: "broadcast", event: "signal", payload: s }); }

  /** joins the private channel; resolves when the channel has let us in, and rejects if it has not (not a member, meeting ended, no connection) */
  async join(timeoutMs = 15000): Promise<void> {
    await ensureRealtimeAuth(this.o.client);
    return new Promise((resolve, reject) => {
      const ch = this.channel = this.o.client.channel(`meeting:${this.o.meetingId}`, { config: { private: true, presence: { key: this.me.id }, broadcast: { self: false } } });
      ch.on("presence", { event: "sync" }, () => this.onSync());
      ch.on("broadcast", { event: "signal" }, ({ payload }) => this.onSignal(payload as Signal));
      ch.on("broadcast", { event: "reaction" }, ({ payload }) => this.onReaction(payload));
      const timer = setTimeout(() => reject(new Error("The meeting did not open. Check your connection and try again.")), timeoutMs);
      ch.subscribe(async (status) => {
        if (status === "SUBSCRIBED") { clearTimeout(timer); await ch.track(this.meta()); this.startMonitor(); resolve(); }
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") { clearTimeout(timer); if (!this.left) reject(new Error("You cannot join this meeting. It may have ended, or you may not be invited.")); }
      });
    });
  }

  private onSync() {
    if (!this.channel || this.left) return;
    const everyone = peersFromPresence(this.channel.presenceState(), this.me.id).filter((p) => !this.blocked.has(p.userId));
    this.roomOf = new Map(everyone.map((p) => [p.userId, p.room ?? null]));
    const present = everyone.filter((p) => sameRoom(p.room, this.room));          // I am connected to the people in my own room only
    const ids = new Set(present.map((p) => p.userId));
    for (const p of present) {
      const known = this.currentSid.get(p.userId);
      if (!known || p.joinedAt >= known.at) this.currentSid.set(p.userId, { sid: p.sid, at: p.joinedAt });
      this.ensure(p.userId, this.currentSid.get(p.userId)!.sid, p.name);       // the live connection, which a message may know of before the channel's list does
      const st = this.peers.get(p.userId)!; st.name = p.name; st.muted = p.muted; st.cameraOff = p.cameraOff; st.sharing = p.sharing;
    }
    for (const id of [...this.links.keys()]) if (!ids.has(id)) { this.drop(id); this.currentSid.delete(id); }
    this.bump();
  }
  /** a link to this person's current join; if they have left and come back (a new join id) the old connection is thrown away and a fresh one made */
  private ensure(id: string, sid: string, name = "Guest") {
    const old = this.links.get(id);
    if (old && sid && old.peerSid && old.peerSid !== sid) { this.drop(id); }
    if (!this.peers.has(id)) this.peers.set(id, { userId: id, name, stream: null, connection: "new", muted: false, cameraOff: false, sharing: false, quality: "good" });
    if (!this.links.has(id)) { const l = new PeerLink(this, id, sid, this.o.iceServers, this.o.local); this.links.set(id, l); const peers = this.links.size, bucket = sizeBucket(peers); if ((this.appliedPlan && this.appliedPlan !== "good") || bucket > 0) void l.applyPlan(planFor(this.appliedPlan ?? "good", peers)); }
  }
  private drop(id: string) { this.links.get(id)?.close(); this.links.delete(id); this.peers.delete(id); }

  private onSignal(sig: Signal) {
    if (this.left || !sig || sig.to !== this.me.id || typeof sig.from !== "string" || sig.from === this.me.id || this.blocked.has(sig.from)) return;
    if (this.roomOf.has(sig.from) && !sameRoom(this.roomOf.get(sig.from), this.room)) return;         // someone in another breakout room
    const sid = typeof sig.sid === "string" ? sig.sid.slice(0, 40) : "";
    const at = typeof sig.at === "number" ? sig.at : 0;
    const known = this.currentSid.get(sig.from);
    if (known && sid && known.sid !== sid) {
      if (at <= known.at) return;                          // a late message from a connection that person has since left
      this.currentSid.set(sig.from, { sid, at });          // they have come back before the channel has said so: this is the live connection
    } else if (!known && sid) this.currentSid.set(sig.from, { sid, at });
    this.ensure(sig.from, sid); this.bump();
    void this.links.get(sig.from)!.handle(sig);
  }
  onRemoteTrack(id: string, stream: MediaStream) { const p = this.peers.get(id); if (p) { p.stream = stream; this.applySilence(id); this.bump(); } }
  private applySilence(id: string) { const st = this.peers.get(id)?.stream; if (st) for (const t of st.getAudioTracks()) t.enabled = !this.silenced.has(id); }

  /** the database's list of people who are out: connections to them are closed and anything from them is ignored */
  setBlocked(ids: Iterable<string>) {
    this.blocked = new Set(ids);
    for (const id of this.blocked) { if (this.links.has(id)) this.drop(id); }
    this.bump();
  }
  /** the database's list of people the host has muted */
  setSilenced(ids: Iterable<string>) {
    this.silenced = new Set(ids);
    for (const id of this.peers.keys()) this.applySilence(id);
    this.bump();
  }
  isBlocked(id: string) { return this.blocked.has(id); }

  // --- reactions (short-lived, from a fixed list of emoji; nothing is kept) ---
  onReactions(fn: (from: string, emoji: Reaction) => void) { this.reactionListeners.add(fn); return () => { this.reactionListeners.delete(fn); }; }
  sendReaction(emoji: Reaction) { if (!isReaction(emoji)) return; void this.channel?.send({ type: "broadcast", event: "reaction", payload: { from: this.me.id, emoji } }); for (const l of this.reactionListeners) l(this.me.id, emoji); }
  private onReaction(payload: unknown) {
    const p = payload as { from?: unknown; emoji?: unknown };
    if (this.left || typeof p?.from !== "string" || p.from === this.me.id || this.blocked.has(p.from) || !isReaction(p.emoji)) return;
    for (const l of this.reactionListeners) l(p.from, p.emoji);
  }

  // --- connection quality: read every few seconds; lower what is sent after two weak readings, raise it after four good ones ---
  private startMonitor() { if (!this.monitor) this.monitor = setInterval(() => { void this.checkQuality(); }, 3000); }
  async checkQuality() {
    if (this.left) return;
    for (const [id, link] of this.links) {
      const st = await link.stats(); if (!st) continue;
      const t = step(this.trackers.get(id) ?? newTracker(), classify(st));
      this.trackers.set(id, t);
      const p = this.peers.get(id); if (p) p.quality = t.level;
    }
    for (const id of [...this.trackers.keys()]) if (!this.links.has(id)) this.trackers.delete(id);
    const level = worst([...this.trackers.values()].map((t) => t.level));
    this.overall = level;
    const key = `${level}:${sizeBucket(this.links.size)}:${this.links.size > 3 ? this.links.size : 0}`;
    if (key !== this.appliedKey) { this.appliedKey = key; this.appliedPlan = level; const plan = planFor(level, this.links.size); await Promise.all([...this.links.values()].map((l) => l.applyPlan(plan))); }
    this.bump();
  }
  onConnection(id: string, state: RTCPeerConnectionState) { const p = this.peers.get(id); if (p) { p.connection = state; this.bump(); } }

  /** go to a breakout room (1 and up), or back to the main room (null): the connections to the people of the room I left are closed at once, and the people of the new room are connected */
  async setRoom(room: number | null) { if (sameRoom(room, this.room)) return; this.room = room; this.onSync(); await this.republish(); }
  get currentRoom() { return this.room; }
  private async republish() { await this.channel?.track(this.meta()); this.bump(); }
  async setMuted(m: boolean) { this.muted = m; for (const t of this.o.local?.getAudioTracks() ?? []) t.enabled = !m; await this.republish(); }
  async setCameraOff(off: boolean) { this.cameraOff = off; for (const t of this.o.local?.getVideoTracks() ?? []) t.enabled = !off; await this.republish(); }

  /** use a different microphone or camera in the middle of a call */
  async switchDevice(kind: "audio" | "video", deviceId: string) {
    const md = navigator.mediaDevices; if (!md?.getUserMedia || !this.o.local) return;
    const next = await md.getUserMedia(kind === "audio" ? { audio: { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true } } : { video: { deviceId: { exact: deviceId } } });
    const track = (kind === "audio" ? next.getAudioTracks() : next.getVideoTracks())[0]; if (!track) return;
    const old = (kind === "audio" ? this.o.local.getAudioTracks() : this.o.local.getVideoTracks())[0];
    track.enabled = kind === "audio" ? !this.muted : !this.cameraOff;
    if (old) { this.o.local.removeTrack(old); old.stop(); }
    this.o.local.addTrack(track);
    if (kind === "audio") await Promise.all([...this.links.values()].map((l) => l.replaceAudio(track)));
    else if (!this.sharing) await Promise.all([...this.links.values()].map((l) => l.replaceVideo(track)));
    this.bump();
  }

  /** send this track as my camera from now on (a camera with its background blurred, or the plain one again); the caller keeps the old track and stops it when it is finished with it */
  async setLocalVideoTrack(track: MediaStreamTrack) {
    const local = this.o.local; if (!local) return;
    track.enabled = !this.cameraOff;
    for (const old of local.getVideoTracks()) local.removeTrack(old);
    local.addTrack(track);
    if (!this.sharing) await Promise.all([...this.links.values()].map((l) => l.replaceVideo(track)));
    this.bump();
  }

  async startShare() {
    if (this.sharing) return;
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const track = stream.getVideoTracks()[0];
    track.onended = () => { void this.stopShare(); };
    this.screen = stream; this.sharing = true;
    await Promise.all([...this.links.values()].map((l) => l.replaceVideo(track)));
    await this.republish();
  }
  async stopShare() {
    if (!this.sharing) return;
    this.screen?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.screen = null; this.sharing = false;
    const cam = this.o.local?.getVideoTracks()[0] ?? null;
    await Promise.all([...this.links.values()].map((l) => l.replaceVideo(cam)));
    await this.republish();
  }

  async leave() {
    if (this.left) return; this.left = true;
    if (this.monitor) { clearInterval(this.monitor); this.monitor = null; }
    this.screen?.getTracks().forEach((t) => t.stop());
    this.o.local?.getTracks().forEach((t) => t.stop());
    for (const l of this.links.values()) l.close();
    this.links.clear(); this.peers.clear();
    const ch = this.channel; this.channel = null;
    if (ch) { await ch.untrack().catch(() => {}); await this.o.client.removeChannel(ch).catch(() => {}); }
    this.bump();
  }
}

/** the relay servers for this meeting, from the server (which checks the person may be in it); on failure, public STUN only, which works on friendly networks */
export async function fetchIceServers(client: SupabaseClient, meetingId: string): Promise<{ servers: RTCIceServer[]; relay: boolean }> {
  try {
    const { data, error } = await client.functions.invoke("meeting-ice", { body: { meeting_id: meetingId } });
    if (!error && Array.isArray(data?.iceServers) && data.iceServers.length) return { servers: data.iceServers as RTCIceServer[], relay: true };
  } catch { /* fall through */ }
  return { servers: [{ urls: ["stun:stun.cloudflare.com:3478"] }], relay: false };
}

/** the person's camera and microphone, falling back to the microphone alone, then to listening only */
export async function openLocalMedia(): Promise<{ stream: MediaStream | null; note: string | null }> {
  const md = navigator.mediaDevices;
  if (!md?.getUserMedia) return { stream: null, note: "This browser cannot use a camera or microphone. You can still watch and listen." };
  try { return { stream: await md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } } }), note: null }; } catch { /* try audio only */ }
  try { return { stream: await md.getUserMedia({ audio: true }), note: "Your camera is not available, so you are joining with sound only." }; } catch { /* listen only */ }
  return { stream: null, note: "Your camera and microphone are blocked, so you are joining to watch and listen. Allow them in your browser to speak." };
}

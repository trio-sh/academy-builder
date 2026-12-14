// @vitest-environment jsdom
/** The call's phase 2 bookkeeping with pretend connections: people the database has removed, people the host has muted, reactions, and sending less video on a weak connection. */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { MeetingSession } from "@/lib/meeting/session";
import { planFor } from "@/lib/meeting/quality";

const made: FakePc[] = [];
class FakeSender { track: { kind: string } | null; params: any = { encodings: [{}] }; constructor(kind: string) { this.track = { kind }; } getParameters() { return JSON.parse(JSON.stringify(this.params)); } async setParameters(p: any) { this.params = p; } async replaceTrack(t: any) { this.track = t; } }
class FakePc {
  signalingState = "stable"; connectionState = "connected"; iceConnectionState = "connected"; localDescription = { toJSON: () => ({}) };
  closed = false; remote: unknown[] = []; senders = [new FakeSender("audio"), new FakeSender("video")]; statsRows: any[] = [];
  ontrack: any; onicecandidate: any; onnegotiationneeded: any; onconnectionstatechange: any; oniceconnectionstatechange: any;
  constructor() { made.push(this); }
  addTrack() {} addTransceiver() {} async setLocalDescription() {} async setRemoteDescription(d: unknown) { this.remote.push(d); } async addIceCandidate() {}
  getSenders() { return this.senders; } getTransceivers() { return []; } restartIce() {} close() { this.closed = true; }
  async getStats() { return { forEach: (cb: (s: any) => void) => this.statsRows.forEach(cb) }; }
}
class FakeTrack { enabled = true; constructor(public kind: string) {} stop() {} }
class FakeStream { constructor(public tracks: FakeTrack[] = []) {} getTracks() { return this.tracks; } getAudioTracks() { return this.tracks.filter((t) => t.kind === "audio"); } getVideoTracks() { return this.tracks.filter((t) => t.kind === "video"); } }

function fakeClient() {
  const handlers: Record<string, (p: any) => void> = {}; let presence: Record<string, unknown[]> = {}; const sent: any[] = [];
  const ch = { on(type: string, f: { event: string }, cb: (p: any) => void) { handlers[`${type}:${f.event}`] = cb; return ch; }, subscribe(cb: (s: string) => void) { setTimeout(() => cb("SUBSCRIBED"), 0); return ch; },
    async track() {}, async untrack() {}, presenceState: () => presence, async send(m: unknown) { sent.push(m); } };
  const client = { channel: () => ch, auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) }, realtime: { setAuth: vi.fn() }, removeChannel: vi.fn(async () => {}) };
  return { client, sent, sync: (p: Record<string, unknown[]>) => { presence = p; handlers["presence:sync"]({}); }, signal: (p: unknown) => handlers["broadcast:signal"]({ payload: p }), reaction: (p: unknown) => handlers["broadcast:reaction"]({ payload: p }) };
}
const meta = (userId: string, sid = `s-${userId}`) => ({ userId, sid, name: userId, muted: false, cameraOff: false, sharing: false, joinedAt: 1 });
const flush = () => new Promise((r) => setTimeout(r, 0));
beforeEach(() => { made.length = 0; vi.stubGlobal("RTCPeerConnection", FakePc); vi.stubGlobal("MediaStream", FakeStream); });
async function start() {
  const f = fakeClient();
  const s = new MeetingSession({ client: f.client as never, meetingId: "m", me: { id: "me", name: "Me" }, iceServers: [], local: new FakeStream([new FakeTrack("audio"), new FakeTrack("video")]) as never });
  await s.join(); return { f, s };
}

describe("people the database has removed", () => {
  it("their connection is closed, they are not reconnected when the channel still shows them, and what they send is ignored", async () => {
    const { f, s } = await start();
    f.sync({ b: [meta("b")], c: [meta("c")] });
    s.setBlocked(["b"]);
    expect(made[0].closed).toBe(true); expect(made[1].closed).toBe(false); expect([...s.peers.keys()]).toEqual(["c"]);
    f.sync({ b: [meta("b")], c: [meta("c")] });
    expect(made.length).toBe(2);
    f.signal({ from: "b", to: "me", sid: "s-b", description: { type: "offer", sdp: "x" } }); await flush();
    expect(made.length).toBe(2); expect(s.isBlocked("b")).toBe(true);
  });
  it("is undone if the database says they are back in", async () => {
    const { f, s } = await start(); f.sync({ b: [meta("b")] }); s.setBlocked(["b"]); s.setBlocked([]);
    f.sync({ b: [meta("b")] }); expect(made.length).toBe(2); expect(made[1].closed).toBe(false);
  });
});

describe("people the host has muted", () => {
  const withStream = (s: MeetingSession, id: string) => { const st = new FakeStream([new FakeTrack("audio"), new FakeTrack("video")]); s.onRemoteTrack(id, st as never); return st; };
  it("their sound is switched off on this side, and only theirs; their video is untouched", async () => {
    const { f, s } = await start(); f.sync({ b: [meta("b")], c: [meta("c")] });
    const sb = withStream(s, "b"), sc = withStream(s, "c");
    s.setSilenced(["b"]);
    expect(sb.getAudioTracks()[0].enabled).toBe(false); expect(sb.getVideoTracks()[0].enabled).toBe(true); expect(sc.getAudioTracks()[0].enabled).toBe(true);
  });
  it("comes back when the database says they have unmuted themselves, and applies to a stream that arrives later", async () => {
    const { f, s } = await start(); f.sync({ b: [meta("b")] });
    s.setSilenced(["b"]); const late = withStream(s, "b"); expect(late.getAudioTracks()[0].enabled).toBe(false);
    s.setSilenced([]); expect(late.getAudioTracks()[0].enabled).toBe(true);
  });
});

describe("reactions", () => {
  it("only emoji from the fixed list are sent or shown", async () => {
    const { f, s } = await start(); const seen: string[] = []; s.onReactions((from, e) => seen.push(`${from}:${e}`));
    s.sendReaction("👍"); s.sendReaction("<script>" as never);
    expect(f.sent.filter((m) => m.event === "reaction").map((m) => m.payload)).toEqual([{ from: "me", emoji: "👍" }]); expect(seen).toEqual(["me:👍"]);
    f.reaction({ from: "b", emoji: "🎉" }); f.reaction({ from: "b", emoji: "<img src=x>" }); f.reaction({ from: 5, emoji: "👍" }); f.reaction(null); f.reaction({ from: "me", emoji: "👍" });
    expect(seen).toEqual(["me:👍", "b:🎉"]);
  });
  it("ignores a reaction from someone who is out, or after leaving", async () => {
    const { f, s } = await start(); const seen: string[] = []; s.onReactions((from, e) => seen.push(`${from}:${e}`));
    s.setBlocked(["b"]); f.reaction({ from: "b", emoji: "👍" }); await s.leave(); f.reaction({ from: "c", emoji: "👍" });
    expect(seen).toEqual([]);
  });
});

describe("weak connections", () => {
  const bad = [{ type: "candidate-pair", nominated: true, currentRoundTripTime: 0.9, availableOutgoingBitrate: 900000 }];
  const good = [{ type: "candidate-pair", nominated: true, currentRoundTripTime: 0.03, availableOutgoingBitrate: 3000000 }];
  const video = (i: number) => made[i].senders[1].params.encodings[0];
  it("sends less video after two weak readings in a row, and none at the worst, but never touches the sound", async () => {
    const { f, s } = await start(); f.sync({ b: [meta("b")] });
    made[0].statsRows = bad;
    await s.checkQuality(); expect(video(0).maxBitrate).toBe(planFor("good").maxBitrate); expect(s.overall).toBe("good");    // one weak reading changes nothing
    await s.checkQuality(); expect(s.overall).toBe("bad"); expect(video(0).active).toBe(false);
    expect(made[0].senders[0].params.encodings[0]).toEqual({});
    expect(s.peers.get("b")!.quality).toBe("bad");
  });
  it("sends full video again after four good readings (one step each time)", async () => {
    const { f, s } = await start(); f.sync({ b: [meta("b")] });
    made[0].statsRows = bad; await s.checkQuality(); await s.checkQuality();
    made[0].statsRows = good; for (let i = 0; i < 4; i++) await s.checkQuality();
    expect(s.overall).toBe("poor"); expect(video(0).active).toBe(true); expect(video(0).maxBitrate).toBe(planFor("poor").maxBitrate); expect(video(0).scaleResolutionDownBy).toBe(planFor("poor").scaleDown);
    for (let i = 0; i < 8; i++) await s.checkQuality(); expect(s.overall).toBe("good"); expect(video(0).maxBitrate).toBe(planFor("good").maxBitrate);
  });
  it("the weakest person decides, and someone who joins afterwards gets the current plan", async () => {
    const { f, s } = await start(); f.sync({ b: [meta("b")], c: [meta("c")] });
    made[0].statsRows = bad; made[1].statsRows = good; await s.checkQuality(); await s.checkQuality();
    expect(s.overall).toBe("bad"); expect(video(1).active).toBe(false);
    f.sync({ b: [meta("b")], c: [meta("c")], d: [meta("d")] }); await flush();
    expect(video(2).active).toBe(false);
  });
  it("a person whose connection cannot be read is not counted against anyone", async () => {
    const { f, s } = await start(); f.sync({ b: [meta("b")] }); made[0].getStats = async () => { throw new Error("no"); };
    await s.checkQuality(); await s.checkQuality(); expect(s.overall).toBe("good");
  });
});

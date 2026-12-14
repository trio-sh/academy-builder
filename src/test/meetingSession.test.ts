// @vitest-environment jsdom
/**
 * The call's own bookkeeping, with a pretend channel and pretend connections: who gets a connection, what happens when someone leaves and comes straight back (the old connection must not be
 * reused, and a late message from it must not disturb the new one), and which messages are ignored. The real thing, in real browsers, is in e2e/meetings-call.spec.ts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { GRACE_MS } from "../lib/meeting/session";
import { MeetingSession } from "@/lib/meeting/session";

const created: FakePc[] = [];
class FakePc {
  signalingState = "stable"; connectionState = "new"; iceConnectionState = "new"; localDescription = { toJSON: () => ({ type: "offer", sdp: "x" }) };
  closed = false; remote: unknown[] = []; added: unknown[] = [];
  ontrack: any; onicecandidate: any; onnegotiationneeded: any; onconnectionstatechange: any; oniceconnectionstatechange: any;
  constructor(public cfg: unknown) { created.push(this); }
  addTrack(t: unknown) { this.added.push(t); } addTransceiver(kind: string, o: unknown) { this.added.push({ kind, o }); }
  remoteDescription: unknown = null; candidates: unknown[] = []; slowRemote = false;
  async setLocalDescription() {} async setRemoteDescription(d: unknown) { if (this.slowRemote) await new Promise((r) => setTimeout(r, 15)); this.remote.push(d); this.remoteDescription = d; }
  async addIceCandidate(c: unknown) { if (!this.remoteDescription) throw new Error("no remote description"); this.candidates.push(c); }
  getSenders() { return []; } getTransceivers() { return []; } restartIce() {} close() { this.closed = true; }
}
class FakeStream { getTracks() { return []; } getAudioTracks() { return []; } getVideoTracks() { return []; } }

function fakeClient() {
  const handlers: Record<string, (p: any) => void> = {}; let presence: Record<string, unknown[]> = {}; const sent: any[] = [];
  const ch = {
    on(type: string, filter: { event: string }, cb: (p: any) => void) { handlers[`${type}:${filter.event}`] = cb; return ch; },
    subscribe(cb: (s: string) => void) { setTimeout(() => cb("SUBSCRIBED"), 0); return ch; },
    async track() {}, async untrack() {}, presenceState: () => presence, async send(m: unknown) { sent.push(m); },
  };
  const client = { channel: vi.fn(() => ch), auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) }, realtime: { setAuth: vi.fn() }, removeChannel: vi.fn(async () => {}) };
  return { client, sent, sync: (p: Record<string, unknown[]>) => { presence = p; handlers["presence:sync"]({}); }, signal: (payload: unknown) => handlers["broadcast:signal"]({ payload }) };
}
const meta = (userId: string, sid: string, over = {}) => ({ userId, sid, name: userId, muted: false, cameraOff: false, sharing: false, joinedAt: 1, ...over });   // joinedAt 1 unless a test says otherwise
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => { created.length = 0; vi.stubGlobal("RTCPeerConnection", FakePc); vi.stubGlobal("MediaStream", FakeStream); });

async function start() {
  const f = fakeClient();
  const s = new MeetingSession({ client: f.client as never, meetingId: "m", me: { id: "me", name: "Me" }, iceServers: [], local: null });
  await s.join();
  return { f, s };
}

describe("who gets a connection", () => {
  it("one for each other person on the channel, never for me, and joins the private channel as me", async () => {
    const { f, s } = await start();
    expect(f.client.channel).toHaveBeenCalledWith("meeting:m", expect.objectContaining({ config: expect.objectContaining({ private: true }) }));
    f.sync({ me: [meta("me", "m1")], b: [meta("b", "b1")], c: [meta("c", "c1")] });
    expect(created.length).toBe(2); expect([...s.peers.keys()].sort()).toEqual(["b", "c"]);
  });
  it("closes the connection of someone who has left, and keeps the others", async () => {
    const { f, s } = await start();
    f.sync({ b: [meta("b", "b1")], c: [meta("c", "c1")] });
    f.sync({ c: [meta("c", "c1")] });
    expect(created.filter((p) => p.closed).length).toBe(1); expect([...s.peers.keys()]).toEqual(["c"]);
  });
  it("takes part without sending anything when there is no camera or microphone (receive only)", async () => {
    const { f } = await start(); f.sync({ b: [meta("b", "b1")] });
    expect(created[0].added).toEqual([{ kind: "audio", o: { direction: "recvonly" } }, { kind: "video", o: { direction: "recvonly" } }]);
  });
});

describe("someone who leaves and comes straight back", () => {
  it("gets a fresh connection, and the old one is thrown away", async () => {
    const { f } = await start();
    f.sync({ b: [meta("b", "first", { joinedAt: 10 })] });
    f.sync({ b: [meta("b", "second", { joinedAt: 20 })] });         // the channel has not yet noticed they left: it simply shows a new join id
    expect(created.length).toBe(2); expect(created[0].closed).toBe(true); expect(created[1].closed).toBe(false);
  });
  it("is not disturbed by a late message from the connection they left", async () => {
    const { f } = await start();
    f.sync({ b: [meta("b", "second", { joinedAt: 20 })] });
    f.signal({ from: "b", to: "me", sid: "first", at: 10, description: { type: "offer", sdp: "stale" } });
    await flush();
    expect(created.length).toBe(1); expect(created[0].closed).toBe(false); expect(created[0].remote).toEqual([]);
  });
  it("still takes a message from their current connection", async () => {
    const { f } = await start();
    f.sync({ b: [meta("b", "second", { joinedAt: 20 })] });
    f.signal({ from: "b", to: "me", sid: "second", at: 20, description: { type: "answer", sdp: "fresh" } });
    await flush();
    expect(created[0].remote).toEqual([{ type: "answer", sdp: "fresh" }]);
  });
  it("takes a message from their NEW connection that arrives before the channel has shown it, and replaces the old connection with a fresh one", async () => {
    const { f } = await start();
    f.sync({ b: [meta("b", "first", { joinedAt: 10 })] });
    f.signal({ from: "b", to: "me", sid: "second", at: 20, description: { type: "offer", sdp: "new" } }); await flush();
    expect(created.length).toBe(2); expect(created[0].closed).toBe(true); expect(created[1].remote).toEqual([{ type: "offer", sdp: "new" }]);
    f.signal({ from: "b", to: "me", sid: "first", at: 10, description: { type: "offer", sdp: "late from the old one" } }); await flush();
    expect(created.length).toBe(2); expect(created[1].closed).toBe(false);
    f.sync({ b: [meta("b", "first", { joinedAt: 10 }), meta("b", "second", { joinedAt: 20 })] });          // the old entry lingers on the channel for a moment: the live one stays
    expect(created.length).toBe(2);
  });
  it("a channel list that still shows only their OLD connection, after their new one has already messaged, does not throw the new connection away", async () => {
    const { f } = await start();
    f.sync({ b: [meta("b", "first", { joinedAt: 10 })] });
    f.signal({ from: "b", to: "me", sid: "second", at: 20, description: { type: "offer", sdp: "new" } }); await flush();
    expect(created.length).toBe(2);
    f.sync({ b: [meta("b", "first", { joinedAt: 10 })] });                                                   // a stale list arrives late
    expect(created.length).toBe(2); expect(created[1].closed).toBe(false);
  });
  it("makes a connection for a message that arrives before the channel has said they are here", async () => {
    const { f, s } = await start();
    f.signal({ from: "b", to: "me", sid: "x1", description: { type: "offer", sdp: "early" } });
    await flush();
    expect(created.length).toBe(1); expect(s.peers.has("b")).toBe(true);
  });
});

describe("messages that are not for this call", () => {
  it("ignores one addressed to someone else, one from me, and malformed ones", async () => {
    const { f, s } = await start();
    for (const m of [{ from: "b", to: "someone-else", description: { type: "offer" } }, { from: "me", to: "me" }, null, "text", { to: "me" }, { from: 5, to: "me" }]) f.signal(m);
    await flush();
    expect(created.length).toBe(0); expect(s.peers.size).toBe(0);
  });
  it("says what it sends is from me, with my join id", async () => {
    const { f, s } = await start();
    f.sync({ b: [meta("b", "b1")] });
    created[0].onicecandidate({ candidate: { toJSON: () => ({ candidate: "c" }) } });
    expect(f.sent[0].payload).toMatchObject({ from: "me", to: "b", sid: s.sid, candidate: { candidate: "c" } });
  });
});

describe("leaving", () => {
  it("closes everything and leaves the channel", async () => {
    const { f, s } = await start();
    f.sync({ b: [meta("b", "b1")] });
    await s.leave();
    expect(created.every((p) => p.closed)).toBe(true); expect(f.client.removeChannel).toHaveBeenCalled(); expect(s.peers.size).toBe(0);
  });
  it("a late message after leaving does nothing", async () => {
    const { f, s } = await start(); await s.leave();
    f.signal({ from: "b", to: "me", sid: "x", description: { type: "offer" } });
    await flush(); expect(created.length).toBe(0);
  });
});

describe("messages from one person are taken in order", () => {
  it("candidates that arrive while their offer is still being taken, or before it, are added after it, none lost, in order", async () => {
    const { f } = await start();
    f.sync({ b: [meta("b", "x1", { joinedAt: 5 })] });
    created[0].slowRemote = true;
    const m = (o: object) => ({ from: "b", to: "me", sid: "x1", at: 5, ...o });
    f.signal(m({ candidate: { candidate: "c0" } }));                                    // before the offer even: held
    f.signal(m({ description: { type: "offer", sdp: "o" } }));
    f.signal(m({ candidate: { candidate: "c1" } })); f.signal(m({ candidate: { candidate: "c2" } }));   // while the offer is being taken
    await new Promise((r) => setTimeout(r, 80));
    expect(created[0].remote.length).toBe(1);
    expect(created[0].candidates).toEqual([{ candidate: "c0" }, { candidate: "c1" }, { candidate: "c2" }]);
  });
});


describe("two people never offer at the same moment", () => {
  const offersTo = (f: { sent: any[] }, to: string) => f.sent.filter((m) => m.event === "signal" && m.payload.to === to && m.payload.description?.type === "offer").length;
  it("the side that yields waits to be offered to, and offers itself only if nothing has come after the grace period", async () => {
    const { f } = await start();
    vi.useFakeTimers();
    try {
      f.sync({ b: [meta("b", "x1")] });                         // "me" > "b": this side yields
      created[0].onnegotiationneeded(); await vi.advanceTimersByTimeAsync(10);
      expect(offersTo(f, "b")).toBe(0);
      await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
      expect(offersTo(f, "b")).toBe(1);
    } finally { vi.useRealTimers(); }
  });
  it("and does not offer at all if their offer came in the meantime", async () => {
    const { f } = await start();
    vi.useFakeTimers();
    try {
      f.sync({ b: [meta("b", "x1")] });
      created[0].onnegotiationneeded();
      f.signal({ from: "b", to: "me", sid: "x1", at: 1, description: { type: "offer", sdp: "theirs" } }); await vi.advanceTimersByTimeAsync(10);
      const before = offersTo(f, "b");                          // (the pretend connection words its answer as an offer too)
      await vi.advanceTimersByTimeAsync(GRACE_MS + 50);
      expect(offersTo(f, "b")).toBe(before);
    } finally { vi.useRealTimers(); }
  });
  it("the other side offers at once, and a later change on the yielding side is offered at once", async () => {
    const { f } = await start();
    vi.useFakeTimers();
    try {
      f.sync({ z: [meta("z", "x1")] });                         // "me" < "z": this side offers
      created[0].onnegotiationneeded(); await vi.advanceTimersByTimeAsync(10);
      expect(offersTo(f, "z")).toBe(1);
      f.sync({ z: [meta("z", "x1")], b: [meta("b", "x2")] });
      const pc = created[1]; pc.remoteDescription = { type: "offer" };      // a connection already made: a later change goes out straight away
      pc.onnegotiationneeded(); await vi.advanceTimersByTimeAsync(10);
      expect(offersTo(f, "b")).toBe(1);
    } finally { vi.useRealTimers(); }
  });
});

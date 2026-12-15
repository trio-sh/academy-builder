// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { defaultNames, myRoom, roster, shuffled, splitEvenly, timeLeft } from "@/lib/meeting/breakouts";
import { peersFromPresence, sameRoom } from "@/lib/meeting/logic";
import { MeetingSession } from "@/lib/meeting/session";

describe("splitting people into rooms", () => {
  it("evenly, in the order given, round and round; nobody lost or doubled", () => {
    const people = ["a", "b", "c", "d", "e"]; const out = splitEvenly(people, 2);
    expect(out).toEqual({ a: 1, b: 2, c: 1, d: 2, e: 1 }); expect(Object.keys(out)).toHaveLength(5);
    const counts = [1, 2].map((r) => Object.values(out).filter((x) => x === r).length); expect(Math.abs(counts[0] - counts[1])).toBeLessThanOrEqual(1);
    expect(splitEvenly(people, 5)).toEqual({ a: 1, b: 2, c: 3, d: 4, e: 5 }); expect(splitEvenly([], 3)).toEqual({}); expect(splitEvenly(people, 0)).toEqual({});
  });
  it("a shuffle keeps everyone, changes the order with a different random source, and never touches the original", () => {
    const people = ["a", "b", "c", "d"]; const a = shuffled(people, () => 0), b = shuffled(people, () => 0.99);
    expect([...a].sort()).toEqual(people); expect([...b].sort()).toEqual(people); expect(a).not.toEqual(b); expect(people).toEqual(["a", "b", "c", "d"]);
    expect(shuffled([], () => 0.5)).toEqual([]);
  });
  it("names for n rooms", () => { expect(defaultNames(3)).toEqual(["Room 1", "Room 2", "Room 3"]); });
});

describe("which room am I in, who is where, the time left", () => {
  const names = ["Room 1", "Room 2"]; const a = new Map<string, number | null>([["me", 2], ["x", 1], ["y", null], ["z", 9]]);
  it("my room while the rooms are open; the main room when closed, when not assigned or when the room does not exist", () => {
    expect(myRoom(true, names, a, "me")).toBe(2); expect(myRoom(false, names, a, "me")).toBeNull(); expect(myRoom(true, names, a, "nobody")).toBeNull(); expect(myRoom(true, names, a, "z")).toBeNull(); expect(myRoom(true, names, a, "y")).toBeNull();
  });
  it("lists the main room first and each room after it; an unknown room counts as the main room", () => {
    expect(roster(names, a, ["me", "x", "y", "z", "w"])).toEqual([["y", "z", "w"], ["x"], ["me"]]);
  });
  it("shows minutes and seconds left, never below zero, and nothing without a limit", () => {
    expect(timeLeft(null, 0)).toBe(""); expect(timeLeft(125_000, 0)).toBe("2:05"); expect(timeLeft(1_000, 0)).toBe("0:01"); expect(timeLeft(500, 0)).toBe("0:01"); expect(timeLeft(0, 5000)).toBe("0:00"); expect(timeLeft(60_000, 0)).toBe("1:00");
  });
});

describe("the room in presence", () => {
  const m = (userId: string, room: unknown) => ({ userId, sid: "s", name: userId, muted: false, cameraOff: false, sharing: false, joinedAt: 1, room });
  it("is read from the channel's presence, and anything that is not a room number from 1 to 10 means the main room", () => {
    const peers = peersFromPresence({ a: [m("a", 2)], b: [m("b", null)], c: [m("c", "7")], d: [m("d", 0)], e: [m("e", 11)], f: [m("f", 1.5)], g: [{ ...m("g", 3), room: undefined }] }, "me");
    expect(Object.fromEntries(peers.map((p) => [p.userId, p.room]))).toEqual({ a: 2, b: null, c: null, d: null, e: null, f: null, g: null });
  });
  it("two people are on the call together only in the same room; unknown counts as the main room", () => {
    expect(sameRoom(1, 1)).toBe(true); expect(sameRoom(1, 2)).toBe(false); expect(sameRoom(null, undefined)).toBe(true); expect(sameRoom(null, 1)).toBe(false);
  });
});

// ---- the call: who is connected to whom when rooms open
const created: any[] = [];
class FakePc {
  signalingState = "stable"; connectionState = "new"; iceConnectionState = "new"; localDescription = { toJSON: () => ({ type: "offer", sdp: "x" }) }; closed = false; remoteDescription: unknown = null;
  ontrack: any; onicecandidate: any; onnegotiationneeded: any; onconnectionstatechange: any; oniceconnectionstatechange: any;
  constructor(public cfg: unknown) { created.push(this); } addTrack() {} addTransceiver() {} async setLocalDescription() {} async setRemoteDescription(d: unknown) { this.remoteDescription = d; } async addIceCandidate() {}
  getSenders() { return []; } getTransceivers() { return []; } restartIce() {} close() { this.closed = true; }
}
class FakeStream { getTracks() { return []; } getAudioTracks() { return []; } getVideoTracks() { return []; } }
function fakeClient() {
  const handlers: Record<string, (p: any) => void> = {}; let presence: Record<string, unknown[]> = {}; const tracked: any[] = [];
  const ch = { on(type: string, f: { event: string }, cb: (p: any) => void) { handlers[`${type}:${f.event}`] = cb; return ch; }, subscribe(cb: (s: string) => void) { setTimeout(() => cb("SUBSCRIBED"), 0); return ch; },
    async track(m: unknown) { tracked.push(m); }, async untrack() {}, presenceState: () => presence, async send() {} };
  const client = { channel: vi.fn(() => ch), auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) }, realtime: { setAuth: vi.fn() }, removeChannel: vi.fn(async () => {}) };
  return { client, tracked, sync: (p: Record<string, unknown[]>) => { presence = p; handlers["presence:sync"]({}); }, signal: (payload: unknown) => handlers["broadcast:signal"]({ payload }) };
}
const meta = (userId: string, room: number | null) => ({ userId, sid: userId + "1", name: userId, muted: false, cameraOff: false, sharing: false, joinedAt: 1, room });
beforeEach(() => { created.length = 0; vi.stubGlobal("RTCPeerConnection", FakePc); vi.stubGlobal("MediaStream", FakeStream); });
async function start() { const f = fakeClient(); const s = new MeetingSession({ client: f.client as never, meetingId: "m", me: { id: "me", name: "Me" }, iceServers: [], local: null }); await s.join(); return { f, s }; }

describe("the call with breakout rooms", () => {
  it("connects me only to the people in my room, and tells the channel which room I am in", async () => {
    const { f, s } = await start();
    f.sync({ me: [meta("me", null)], a: [meta("a", null)], b: [meta("b", 1)], c: [meta("c", 1)] });
    expect([...s.peers.keys()].sort()).toEqual(["a"]);                                                          // the main room: a only
    await s.setRoom(1);
    expect([...s.peers.keys()].sort()).toEqual(["b", "c"]); expect(f.tracked.at(-1).room).toBe(1);             // room 1: b and c; a is left behind
    expect(created.filter((p) => p.closed)).toHaveLength(1);                                                    // exactly the connection to a was closed
  });
  it("closes the connection of a person who moves to another room and connects a person who arrives in mine", async () => {
    const { f, s } = await start(); await s.setRoom(2);
    f.sync({ me: [meta("me", 2)], a: [meta("a", 2)] }); expect([...s.peers.keys()]).toEqual(["a"]);
    f.sync({ me: [meta("me", 2)], a: [meta("a", 3)] }); expect([...s.peers.keys()]).toEqual([]);               // a moved on
    f.sync({ me: [meta("me", 2)], a: [meta("a", 3)], d: [meta("d", 2)] }); expect([...s.peers.keys()]).toEqual(["d"]);
  });
  it("back in the main room, everyone in the main room is connected again; going to the room I am already in changes nothing", async () => {
    const { f, s } = await start(); f.sync({ me: [meta("me", null)], a: [meta("a", null)], b: [meta("b", 1)] });
    await s.setRoom(1); expect([...s.peers.keys()]).toEqual(["b"]); const n = f.tracked.length; await s.setRoom(1); expect(f.tracked.length).toBe(n);
    await s.setRoom(null); expect([...s.peers.keys()]).toEqual(["a"]); expect(s.currentRoom).toBeNull();
  });
  it("a message from someone in another room is ignored and makes no connection; one from my room is handled", async () => {
    const { f, s } = await start(); await s.setRoom(1); f.sync({ me: [meta("me", 1)], a: [meta("a", 2)], b: [meta("b", 1)] });
    f.signal({ from: "a", to: "me", sid: "a1", at: 1, description: { type: "offer", sdp: "x" } }); expect(s.peers.has("a")).toBe(false); expect(created).toHaveLength(1);    // only b's connection exists
    f.signal({ from: "b", to: "me", sid: "b1", at: 1, candidate: { candidate: "c" } }); expect(s.peers.has("b")).toBe(true);
  });
});

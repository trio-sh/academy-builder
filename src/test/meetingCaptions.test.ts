import { describe, it, expect, vi } from "vitest";
import { Listener, shouldListen, speechCtor, splitForSend, transcriptState, transcriptText, type SpeechRecognitionLike } from "@/lib/meeting/captions";

const ME = "me", OTHER = "other";
const on = (kind: string, extra = {}) => ({ kind, transcribe: true, ...extra });

describe("when the transcript is running", () => {
  it("is off unless the host turned it on, and off once the meeting has ended", () => {
    expect(transcriptState(null, [ME], [], ME).active).toBe(false);
    expect(transcriptState({ kind: "board", transcribe: false }, [ME, OTHER], [], ME)).toEqual({ active: false, waitingFor: [], mine: null, mayCapture: false });
    expect(transcriptState(on("board", { status: "ended" }), [ME, OTHER], [], ME).active).toBe(false);
  });
  it("runs at once for a board or employer meeting, for everyone who has not said no", () => {
    for (const kind of ["board", "admin_employer"]) {
      expect(transcriptState(on(kind), [ME, OTHER], [], ME)).toEqual({ active: true, waitingFor: [], mine: null, mayCapture: true });
      expect(transcriptState(on(kind), [ME, OTHER], [{ user_id: ME, agreed: false }], ME)).toMatchObject({ active: true, mine: false, mayCapture: false });
      expect(transcriptState(on(kind), [ME, OTHER], [{ user_id: OTHER, agreed: false }], ME).mayCapture).toBe(true);      // someone else saying no does not stop mine
    }
  });
  it("waits for every person in a mentor and candidate meeting, and stops for everyone if one says no", () => {
    expect(transcriptState(on("mentor_candidate"), [ME, OTHER], [{ user_id: ME, agreed: true }], ME)).toMatchObject({ active: false, waitingFor: [OTHER], mayCapture: false, mine: true });
    expect(transcriptState(on("mentor_candidate"), [ME, OTHER], [{ user_id: ME, agreed: true }, { user_id: OTHER, agreed: true }], ME)).toMatchObject({ active: true, waitingFor: [], mayCapture: true });
    expect(transcriptState(on("mentor_candidate"), [ME, OTHER], [{ user_id: ME, agreed: true }, { user_id: OTHER, agreed: false }], ME)).toMatchObject({ active: false, waitingFor: [OTHER], mayCapture: false });
  });
  it("listens only when running for me, in the call, with my microphone on, in a browser that can", () => {
    const s = transcriptState(on("board"), [ME], [], ME);
    expect(shouldListen(s, true, true, true)).toBe(true);
    expect(shouldListen(s, false, true, true)).toBe(false); expect(shouldListen(s, true, false, true)).toBe(false); expect(shouldListen(s, true, true, false)).toBe(false);
    expect(shouldListen(transcriptState(on("board"), [ME], [{ user_id: ME, agreed: false }], ME), true, true, true)).toBe(false);
  });
});

describe("cutting a phrase to send", () => {
  it("keeps short phrases whole, cleans spaces, and cuts long ones at a space, losing nothing", () => {
    expect(splitForSend("  hello   world ")).toEqual(["hello world"]); expect(splitForSend("   ")).toEqual([]);
    const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
    const parts = splitForSend(long); expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(900);
    expect(parts.join(" ")).toBe(long);
    expect(splitForSend("x".repeat(2000)).every((p) => p.length <= 900)).toBe(true);
  });
});

class FakeRec implements SpeechRecognitionLike {
  static all: FakeRec[] = [];
  lang = ""; continuous = false; interimResults = false; onresult: any = null; onerror: any = null; onend: any = null; started = false; aborted = false;
  constructor() { FakeRec.all.push(this); }
  start() { this.started = true; } stop() {} abort() { this.aborted = true; }
  say(parts: { t: string; final: boolean }[], from = 0) { this.onresult({ resultIndex: from, results: parts.map((p) => Object.assign([{ transcript: p.t }], { isFinal: p.final })) }); }
}
function listener(over: Partial<ConstructorParameters<typeof Listener>[0]> = {}) {
  FakeRec.all = []; const timers: { fn: () => void; ms: number }[] = []; let t = 0; const finals: string[] = [], interims: string[] = [], states: string[] = [];
  const l = new Listener({ ctor: FakeRec as never, lang: "en-GB", onFinal: (x) => finals.push(x), onInterim: (x) => interims.push(x), onState: (s) => states.push(s), setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {}, now: () => t, ...over });
  return { l, finals, interims, states, timers, tick: (ms: number) => { t += ms; } };
}
describe("listening", () => {
  it("passes on finished phrases and the live partial one, in the person's language", () => {
    const { l, finals, interims } = listener(); l.start(); const r = FakeRec.all[0];
    expect(r.lang).toBe("en-GB"); expect(r.continuous && r.interimResults).toBe(true);
    r.say([{ t: "hello there", final: false }]); expect(interims.at(-1)).toBe("hello there");
    r.say([{ t: " hello there ", final: true }, { t: "how are", final: false }]); expect(finals).toEqual(["hello there"]); expect(interims.at(-1)).toBe("how are");
    r.say([{ t: "   ", final: true }]); expect(finals).toEqual(["hello there"]);
  });
  it("starts again when the browser ends it by itself, while wanted, and stays stopped once stopped", () => {
    const { l, timers, tick, states } = listener(); l.start(); tick(20000); FakeRec.all[0].onend();
    expect(timers.length).toBe(1); timers[0].fn(); expect(FakeRec.all.length).toBe(2); expect(FakeRec.all[1].started).toBe(true);
    l.stop(); expect(FakeRec.all[1].aborted).toBe(true); expect(states.at(-1)).toBe("idle");
    FakeRec.all[1].onend?.(); expect(timers.length).toBe(1);
  });
  it("gives up when it keeps ending at once, and when the person has blocked the microphone", () => {
    const a = listener(); a.l.start();
    for (let i = 0; i < 5; i++) { FakeRec.all.at(-1)!.onend(); a.timers.at(-1)?.fn(); }
    expect(a.states.at(-1)).toBe("unavailable");
    const b = listener(); b.l.start(); FakeRec.all[0].onerror({ error: "not-allowed" }); FakeRec.all[0].onend(); expect(b.states.at(-1)).toBe("blocked"); expect(b.timers.length).toBe(0);
    const c = listener({ ctor: class extends FakeRec { start() { throw new Error("busy"); } } as never }); c.l.start(); expect(c.states.at(-1)).toBe("unavailable");
  });
  it("ordinary errors (no speech, network) do not stop it", () => {
    const { l, timers, tick, states } = listener(); l.start(); tick(20000); FakeRec.all[0].onerror({ error: "no-speech" }); FakeRec.all[0].onend();
    expect(states.at(-1)).toBe("listening"); expect(timers.length).toBe(1);
  });
  it("finds the browser's recogniser, or none", () => {
    class A {} ; expect(speechCtor({ webkitSpeechRecognition: A as never })).toBe(A); expect(speechCtor({ SpeechRecognition: A as never })).toBe(A); expect(speechCtor({})).toBeNull(); expect(speechCtor(undefined)).toBeNull();
    void vi;
  });
});

describe("the text file", () => {
  it("has the title, the notes if any, and each line with its time and speaker", () => {
    const t = transcriptText("Board", [{ speaker: "Ada", text: "Hello", at: "2027-03-01T14:05:00Z" }, { speaker: "Bo", text: "Hi", at: "bad" }], "Summary\n- x");
    expect(t).toBe("Board\n\nNOTES\nSummary\n- x\n\nTRANSCRIPT\n[14:05 UTC] Ada: Hello\nBo: Hi\n");
    expect(transcriptText("T", [], null)).toBe("T\n\nTRANSCRIPT\n\n");
  });
});

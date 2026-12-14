/**
 * Captions and the transcript, in the browser. Speech recognition is the browser's own (each person's browser listens to that person only, so who said what is never a guess); this file holds the rules
 * for when it may listen, how it restarts, and how finished phrases are cut and sent. The database decides what is kept; these rules only avoid asking it for what it would refuse.
 */
export interface Consent { user_id: string; agreed: boolean }
export interface TranscriptMeeting { kind: string; transcribe: boolean; status?: string }

export interface TranscriptState {
  /** the transcript is running for this meeting */
  active: boolean;
  /** the host has asked, but a mentor and candidate meeting still needs these people to agree */
  waitingFor: string[];
  /** my own answer: true, false, or not given yet */
  mine: boolean | null;
  /** the browser should take my words down now */
  mayCapture: boolean;
}
export function transcriptState(m: TranscriptMeeting | null, memberIds: string[], consents: Consent[], myId: string): TranscriptState {
  if (!m || !m.transcribe || m.status === "ended") return { active: false, waitingFor: [], mine: consents.find((c) => c.user_id === myId)?.agreed ?? null, mayCapture: false };
  const answer = new Map(consents.map((c) => [c.user_id, c.agreed]));
  const mine = answer.get(myId) ?? null;
  const needAll = m.kind === "mentor_candidate";
  const waitingFor = needAll ? memberIds.filter((id) => answer.get(id) !== true) : [];
  const active = waitingFor.length === 0;
  return { active, waitingFor, mine, mayCapture: active && mine !== false };
}
/** listen only while it is running for me, I am in the call, and my own microphone is on */
export const shouldListen = (s: TranscriptState, live: boolean, micOn: boolean, supported: boolean) => supported && live && micOn && s.mayCapture;

/** a long phrase is cut at a space so each part fits what the database accepts */
export function splitForSend(text: string, max = 900): string[] {
  const t = text.replace(/\s+/g, " ").trim(); if (!t) return [];
  const out: string[] = []; let rest = t;
  while (rest.length > max) { let cut = rest.lastIndexOf(" ", max); if (cut < max / 2) cut = max; out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim(); }
  if (rest) out.push(rest);
  return out;
}

type Ctor = new () => SpeechRecognitionLike;
export interface SpeechRecognitionLike {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null; onstart?: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
export const speechCtor = (w: { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor } | undefined): Ctor | null => w?.SpeechRecognition ?? w?.webkitSpeechRecognition ?? null;

export type ListenState = "idle" | "listening" | "blocked" | "unavailable";
export interface ListenOptions {
  ctor: Ctor; lang: string;
  onInterim: (text: string) => void; onFinal: (text: string) => void; onState: (s: ListenState) => void;
  /** timers are passed in so the restart rules can be tested without waiting */
  setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (h: unknown) => void; now?: () => number;
}
/** keeps the browser's recogniser running while wanted: it ends by itself every so often, and is started again; it gives up if it keeps failing at once, or if the person said no to the microphone */
export class Listener {
  private rec: SpeechRecognitionLike | null = null; private wanted = false; private quickEnds = 0; private startedAt = 0; private timer: unknown = null;
  constructor(private o: ListenOptions) {}
  private now = () => (this.o.now ?? Date.now)();
  start() { if (this.wanted) return; this.wanted = true; this.quickEnds = 0; this.begin(); }
  stop() {
    this.wanted = false; if (this.timer != null) { (this.o.clearTimer ?? clearTimeout)(this.timer as never); this.timer = null; }
    const r = this.rec; this.rec = null; if (r) { r.onresult = r.onerror = r.onend = null; try { r.abort(); } catch { /* already stopped */ } }
    this.o.onInterim(""); this.o.onState("idle");
  }
  private begin() {
    if (!this.wanted) return;
    const r = new this.o.ctor(); this.rec = r; r.lang = this.o.lang; r.continuous = true; r.interimResults = true;
    r.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]; const text = String(res[0]?.transcript ?? "").trim();
        if (res.isFinal) { if (text) this.o.onFinal(text); } else interim += (interim ? " " : "") + text;
      }
      this.o.onInterim(interim);
    };
    r.onerror = (e: any) => {
      const code = String(e?.error ?? "");
      if (code === "not-allowed" || code === "service-not-allowed") { this.wanted = false; this.o.onState("blocked"); }
      else if (code === "language-not-supported") { this.wanted = false; this.o.onState("unavailable"); }
      // "no-speech", "aborted", "network" and the rest: the end handler starts it again, with a limit
    };
    r.onend = () => {
      this.o.onInterim("");
      if (!this.wanted) return;
      const ranFor = this.now() - this.startedAt;
      this.quickEnds = ranFor < 1500 ? this.quickEnds + 1 : 0;
      if (this.quickEnds >= 5) { this.wanted = false; this.o.onState("unavailable"); return; }
      this.timer = (this.o.setTimer ?? setTimeout)(() => { this.timer = null; this.begin(); }, Math.min(4000, 200 * 2 ** this.quickEnds)) as unknown;
    };
    this.startedAt = this.now();
    try { r.start(); this.o.onState("listening"); } catch { this.o.onState("unavailable"); this.wanted = false; }
  }
}

/** the transcript as a plain text file */
export function transcriptText(title: string, lines: { speaker: string; text: string; at: string }[], notes: string | null): string {
  const time = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? "" : `[${d.toISOString().slice(11, 16)} UTC] `; };
  return `${title}\n\n${notes ? `NOTES\n${notes}\n\n` : ""}TRANSCRIPT\n${lines.map((l) => `${time(l.at)}${l.speaker}: ${l.text}`).join("\n")}\n`;
}

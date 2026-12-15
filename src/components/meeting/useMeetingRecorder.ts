import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useMeetingClient } from "./MeetingClientContext";
import { BUCKET, PartedRecorder, makeBrowserDeps, partName, type TileSource } from "@/lib/meeting/recorder";
import { explain } from "@/lib/meeting/logic";

export interface RecorderEnv {
  /** everyone to draw: me and the others, with the page's video element for each */
  tiles: () => TileSource[];
  /** everyone to hear: my microphone (unless I have muted) and each other person's sound (unless the host muted them) */
  audio: () => Map<string, MediaStream>;
}
/**
 * The host's browser records the meeting. The database says when a recording is running (everyone sees the notice from it); this keeps the recorder in step with that: it starts when the host starts one, carries
 * on after a page reload, and stops (saving the last part first) when the host stops it, leaves, ends the meeting, or the database turns it off (a person in a mentor meeting withdrew their agreement).
 */
export function useMeetingRecorder(o: { meetingId: string; isHost: boolean; live: boolean; recording: boolean; recordingId: string | null; savedParts: number; env: RecorderEnv }) {
  const { client, db } = useMeetingClient();
  const [state, setState] = useState<"off" | "starting" | "recording" | "stopping">("off");
  const active = useRef<{ id: string; rec: PartedRecorder; dispose: () => void } | null>(null);
  const env = useRef(o.env); env.current = o.env;
  const sawOn = useRef<string | null>(null);          // the recording the database has confirmed as running (so a flag that has not arrived yet is not read as "turned off")
  const done = useRef<Set<string>>(new Set());         // recordings this browser has finished: never started again by a late update

  const begin = useCallback(async (recordingId: string, firstPart: number): Promise<boolean> => {
    if (active.current) return true;
    const segMs = Number((window as unknown as { __t3aRecSegmentMs?: number }).__t3aRecSegmentMs) || undefined;
    const made = makeBrowserDeps({
      getTiles: () => env.current.tiles(), getAudio: () => env.current.audio(),
      onError: (m) => toast.error(m),
      upload: async (part, blob, seconds) => {
        const path = partName(o.meetingId, recordingId, part);
        const { error } = await client.storage.from(BUCKET).upload(path, blob, { contentType: "video/webm", upsert: false });
        if (error && !/already exists|Duplicate/i.test(error.message)) throw error;
        const { error: e2 } = await db.rpc("meeting_recording_part", { p_recording: recordingId, p_part: part, p_bytes: blob.size, p_seconds: seconds });
        if (e2) throw new Error(e2.message);
      },
    });
    if (!made) { toast.error("This browser cannot record. Use a recent Chrome, Edge or Firefox on a computer."); return false; }
    const rec = new PartedRecorder(made.deps, { segmentMs: segMs, firstPart });
    active.current = { id: recordingId, rec, dispose: made.dispose }; rec.start(); setState("recording"); return true;
  }, [client, db, o.meetingId]);

  /** stop recording here, save what is left, and tell the database (unless it already knows) */
  const finish = useCallback(async (tellDatabase = true) => {
    const a = active.current; if (!a) return; active.current = null; done.current.add(a.id); sawOn.current = null; setState("stopping");
    try { await a.rec.stop(); } finally { a.dispose(); }
    if (tellDatabase) { const { error } = await db.rpc("meeting_recording_stop", { p_recording: a.id }); if (error) toast.error(explain(error.message)); }
    setState("off");
  }, [db]);

  const start = useCallback(async () => {
    setState("starting");
    const { data, error } = await db.rpc("meeting_recording_start", { p_meeting: o.meetingId });
    if (error) { setState("off"); toast.error(explain(error.message)); return; }
    if (!(await begin(data as string, 1))) await db.rpc("meeting_recording_stop", { p_recording: data as string }).then(() => setState("off"));
  }, [db, begin, o.meetingId]);

  // the host's page was reloaded or came back while a recording is running: carry on with the next part
  useEffect(() => { if (o.isHost && o.live && o.recording && o.recordingId && !active.current && state === "off" && !done.current.has(o.recordingId)) void begin(o.recordingId, o.savedParts + 1); }, [o.isHost, o.live, o.recording, o.recordingId, o.savedParts, state, begin]);
  // the database turned it off (or the host did elsewhere): stop here too
  useEffect(() => { if (o.recording && active.current && o.recordingId === active.current.id) sawOn.current = o.recordingId; }, [o.recording, o.recordingId, state]);
  useEffect(() => { if (!o.recording && active.current && state === "recording" && sawOn.current === active.current.id) void finish(true); }, [o.recording, state, finish]);
  useEffect(() => () => { const a = active.current; if (a) { active.current = null; void a.rec.stop().finally(a.dispose); } }, []);
  return { state, start, stop: () => finish(true), finish, running: () => !!active.current };
}

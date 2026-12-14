import { useEffect, useState } from "react";
import { Download, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useMeetingClient } from "./MeetingClientContext";
import { BUCKET } from "@/lib/meeting/recorder";
import { explain } from "@/lib/meeting/logic";
import type { RecordingRow } from "./useMeetingState";

const clock = (s: number) => `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ""}${String(Math.floor((s % 3600) / 60)).padStart(Math.floor(s / 3600) ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;

/** the recordings of a meeting, for the people who were let into it: watch them one part after another, download a part, and (the host) delete the whole recording */
export function RecordingsPanel({ recordings, isHost, onChanged, tone = "dark" }: { recordings: RecordingRow[]; isHost: boolean; onChanged: () => void; tone?: "dark" | "light" }) {
  const { client, db } = useMeetingClient();
  const [open, setOpen] = useState<string | null>(null); const [urls, setUrls] = useState<{ path: string; url: string; part: number }[]>([]); const [idx, setIdx] = useState(0); const [err, setErr] = useState<string | null>(null);
  const sub = tone === "dark" ? "text-slate-400" : "text-slate-500"; const btn = tone === "dark" ? "rounded bg-slate-700 px-2 py-1 text-xs" : "rounded border px-2 py-1 text-xs";
  useEffect(() => {
    if (!open) return; let on = true; setErr(null); setUrls([]); setIdx(0);
    (async () => {
      const { data: parts, error } = await db.from("meeting_recording_parts").select("part,path").eq("recording_id", open).order("part");
      if (error || !parts?.length) { if (on) setErr("There is nothing to play yet."); return; }
      const { data: signed, error: e2 } = await client.storage.from(BUCKET).createSignedUrls(parts.map((p: any) => p.path), 3600);
      if (!on) return; if (e2 || !signed) return setErr("The recording could not be opened right now.");
      setUrls(signed.map((s: any, i: number) => ({ path: s.path ?? parts[i].path, url: s.signedUrl, part: parts[i].part })).filter((u: any) => u.url));
    })();
    return () => { on = false; };
  }, [open, client, db]);
  const remove = async (r: RecordingRow) => {
    if (!window.confirm("Delete this recording for everyone? This cannot be undone.")) return;
    const { data: paths, error } = await db.rpc("meeting_recording_delete", { p_recording: r.recording_id });
    if (error) return void toast.error(explain(error.message));
    if (Array.isArray(paths) && paths.length) { const { error: e2 } = await client.storage.from(BUCKET).remove(paths); if (e2) toast.error("The recording is gone from the list, but some files could not be removed. Try again from the meeting page."); }
    setOpen(null); toast.success("Recording deleted"); onChanged();
  };
  return (
    <div className="space-y-3 p-3 text-sm" data-testid="recordings-panel">
      {recordings.length === 0 && <p className={sub}>No recordings of this meeting.</p>}
      <ul className="space-y-2">
        {recordings.map((r) => (
          <li key={r.recording_id} data-testid="recording-row" data-status={r.status} className={`rounded border p-2 ${tone === "dark" ? "border-white/10 bg-slate-800" : "bg-white"}`}>
            <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{new Date(r.started_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span>
              <span className={`text-xs ${sub}`}>{r.status === "recording" ? "recording now…" : r.parts === 0 ? "nothing was saved" : `${clock(r.seconds)} in ${r.parts} part${r.parts === 1 ? "" : "s"}`}</span></div>
            <div className="mt-2 flex flex-wrap gap-2">
              {r.parts > 0 && <button data-testid={`recording-play-${r.recording_id}`} className={btn} onClick={() => setOpen(open === r.recording_id ? null : r.recording_id)}>{open === r.recording_id ? "Close" : "Watch"}</button>}
              {isHost && r.status !== "recording" && <button data-testid={`recording-delete-${r.recording_id}`} className={`${btn} flex items-center gap-1 text-red-300`} onClick={() => remove(r)}><Trash2 className="h-3 w-3" />Delete</button>}
            </div>
            {open === r.recording_id && (
              <div className="mt-2 space-y-2">
                {err && <p className="text-amber-200">{err}</p>}
                {urls[idx] && <video data-testid="recording-player" key={urls[idx].url} src={urls[idx].url} controls autoPlay={idx > 0} playsInline className="w-full rounded bg-black" onEnded={() => setIdx((i) => (i + 1 < urls.length ? i + 1 : i))} />}
                {urls.length > 1 && <div className="flex flex-wrap gap-1" data-testid="recording-parts">{urls.map((u, i) => <button key={u.path} className={`${btn} ${i === idx ? "ring-1 ring-indigo-400" : ""}`} onClick={() => setIdx(i)}>Part {u.part}</button>)}</div>}
                <div className="flex flex-wrap gap-2">{urls.map((u) => <a key={u.path} href={u.url} download={`recording-part-${u.part}.webm`} className={`${btn} flex items-center gap-1`}><Download className="h-3 w-3" />Part {u.part}</a>)}</div>
              </div>)}
          </li>))}
      </ul>
    </div>
  );
}

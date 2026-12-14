import { Download, Sparkles, Trash2 } from "lucide-react";
import type { CaptionRow } from "./useMeetingState";

export interface TranscriptLine { id: number; speaker: string; text: string; at: string }
/** the transcript and the notes of one meeting: shown in the call, and on the page of a meeting that has ended */
export function TranscriptPanel({ lines, notes, isHost, busy, onMakeNotes, onDelete, onDownload, tone = "dark", empty }: {
  lines: TranscriptLine[]; notes: string | null; isHost: boolean; busy: boolean; onMakeNotes: () => void; onDelete: () => void; onDownload: () => void; tone?: "dark" | "light"; empty: string;
}) {
  const btn = tone === "dark" ? "rounded bg-slate-700 px-2 py-1 text-xs" : "rounded border px-2 py-1 text-xs";
  const sub = tone === "dark" ? "text-slate-400" : "text-slate-500";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 text-sm" data-testid="transcript-panel">
      <div className="flex flex-wrap gap-2">
        {lines.length > 0 && <button data-testid="transcript-download" className={`${btn} flex items-center gap-1`} onClick={onDownload}><Download className="h-3 w-3" />Download</button>}
        {isHost && lines.length > 0 && <button data-testid="notes-make" disabled={busy} className={`${btn} flex items-center gap-1 disabled:opacity-50`} onClick={onMakeNotes}><Sparkles className="h-3 w-3" />{busy ? "Making notes…" : notes ? "Make the notes again" : "Make notes"}</button>}
        {isHost && (lines.length > 0 || notes) && <button data-testid="transcript-delete" className={`${btn} flex items-center gap-1 text-red-300`} onClick={onDelete}><Trash2 className="h-3 w-3" />Delete</button>}
      </div>
      {notes && <section data-testid="notes" className={`whitespace-pre-wrap rounded border p-2 ${tone === "dark" ? "border-white/10 bg-slate-800" : "bg-slate-50"}`}><h3 className={`mb-1 text-xs uppercase tracking-wide ${sub}`}>Notes (made by AI from the transcript; check them)</h3>{notes}</section>}
      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto" data-testid="transcript-list">
        {lines.length === 0 && <li className={sub}>{empty}</li>}
        {lines.map((l) => <li key={l.id}><span className="font-semibold">{l.speaker}</span> <span className={`text-xs ${sub}`}>{new Date(l.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span><div>{l.text}</div></li>)}
      </ul>
    </div>
  );
}
export const toLines = (rows: CaptionRow[], nameOf: (id: string) => string): TranscriptLine[] => rows.map((r) => ({ id: r.caption_id, speaker: r.speaker_id ? nameOf(r.speaker_id) : "Speaker", text: r.body, at: r.spoken_at }));

import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Video } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RECURRENCES, MAX_OCCURRENCES, browserZone, occurrences, type Recurrence } from "@/lib/meeting/schedule";
import { explain } from "@/lib/meeting/logic";
import { sendMeetingEmail } from "@/lib/meeting/email";

const db = supabase as unknown as { rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
const field = "w-full rounded border p-2 text-sm";

/** a mentor books (or starts now) a video session with one of their candidates: the same meeting the Meetings page makes, with the candidate already chosen. The database allows it only for an active assignment. */
export function ScheduleSessionButton({ candidateUserId, candidateName, disabled }: { candidateUserId: string | undefined; candidateName: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(`Session with ${candidateName}`.slice(0, 120));
  const [when, setWhen] = useState<"now" | "later">("later");
  const [date, setDate] = useState(""); const [time, setTime] = useState("10:00"); const [duration, setDuration] = useState(45);
  const [tz, setTz] = useState(browserZone()); const [rec, setRec] = useState<Recurrence>("none"); const [count, setCount] = useState(4);
  const [emailIt, setEmailIt] = useState(true); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [done, setDone] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setDone(null);
    if (!candidateUserId) return setError("This candidate has no account to invite yet.");
    const args: Record<string, unknown> = { p_kind: "mentor_candidate", p_title: title, p_invitees: [candidateUserId], p_waiting_room: false };
    if (when === "later") {
      if (!date) return setError("Choose the date.");
      const starts = occurrences({ date, time }, tz, rec, count);
      if (starts[0].getTime() < Date.now() - 5 * 60000) return setError("That time has already passed.");
      Object.assign(args, { p_starts: starts.map((d) => d.toISOString()), p_duration: duration, p_timezone: tz, p_recurrence: rec });
    }
    setBusy(true);
    const { data, error: err } = await db.rpc("meeting_create", args);
    if (err) { setBusy(false); return setError(explain(err.message)); }
    if (emailIt) { const m = await sendMeetingEmail(data as string); (m.ok ? toast.success : toast.error)(m.message); }
    setBusy(false);
    if (when === "now") { window.location.assign(`/meet/${data}`); return; }
    setDone(rec === "none" ? "Session scheduled." : `${count} sessions scheduled.`);
  };

  return (
    <>
      <Button size="sm" variant="outline" data-testid="schedule-session" disabled={disabled || !candidateUserId} onClick={() => { setOpen(true); setDone(null); setError(null); }}>
        <Video className="w-4 h-4 mr-1" /> Schedule a session
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid="schedule-dialog" className="max-w-md">
          <DialogHeader><DialogTitle>Schedule a video session</DialogTitle><DialogDescription>With {candidateName}. They get an invitation and can join from The 3rd Academy.</DialogDescription></DialogHeader>
          <form onSubmit={submit} className="space-y-3 text-sm">
            <label className="block">Title<input data-testid="ss-title" className={field} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} /></label>
            <div className="flex gap-4"><label className="flex items-center gap-1"><input type="radio" name="ss-when" checked={when === "later"} onChange={() => setWhen("later")} />Pick a time</label><label className="flex items-center gap-1"><input type="radio" name="ss-when" data-testid="ss-now" checked={when === "now"} onChange={() => setWhen("now")} />Start now</label></div>
            {when === "later" && (
              <div className="grid grid-cols-2 gap-2">
                <label>Date<input data-testid="ss-date" type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} /></label>
                <label>Time<input data-testid="ss-time" type="time" className={field} value={time} onChange={(e) => setTime(e.target.value)} /></label>
                <label>Length (minutes)<input type="number" min={5} max={480} className={field} value={duration} onChange={(e) => setDuration(Number(e.target.value) || 45)} /></label>
                <label>Time zone<input className={field} value={tz} onChange={(e) => setTz(e.target.value)} /></label>
                <label>Repeat<select data-testid="ss-repeat" className={field} value={rec} onChange={(e) => setRec(e.target.value as Recurrence)}>{RECURRENCES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></label>
                {rec !== "none" && <label>How many<input type="number" min={2} max={MAX_OCCURRENCES} className={field} value={count} onChange={(e) => setCount(Math.min(MAX_OCCURRENCES, Math.max(2, Number(e.target.value) || 2)))} /></label>}
              </div>
            )}
            <label className="flex items-center gap-2"><input type="checkbox" checked={emailIt} onChange={(e) => setEmailIt(e.target.checked)} />Email them the invitation</label>
            {error && <p role="alert" data-testid="ss-error" className="text-red-700">{error}</p>}
            {done && <p role="status" data-testid="ss-done" className="text-green-700">{done} <Link className="underline" to="/meetings">See it in Meetings</Link></p>}
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Close</Button><Button data-testid="ss-submit" type="submit" disabled={busy || !title.trim()}>{busy ? "Working…" : when === "now" ? "Start the session" : "Schedule"}</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

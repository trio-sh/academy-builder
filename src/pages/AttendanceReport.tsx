import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ClipboardList } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { KIND_LABEL } from "@/lib/meeting/logic";
import { byMeeting, byPerson, toCsv, type AttRow } from "@/lib/meeting/attendance";

const db = supabase as unknown as { rpc: (f: string, a?: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const when = (t: string) => new Date(t).toLocaleString();

/** administrators: who attended which meetings, for a period, with a spreadsheet to keep */
export default function AttendanceReport() {
  const [from, setFrom] = useState(iso(new Date(Date.now() - 90 * 86400000))); const [to, setTo] = useState(iso(new Date(Date.now() + 86400000)));
  const [rows, setRows] = useState<AttRow[] | null>(null); const [error, setError] = useState<string | null>(null); const [tab, setTab] = useState<"meetings" | "people">("meetings");
  const load = useCallback(async () => {
    setError(null); setRows(null);
    const { data, error: e } = await db.rpc("meeting_attendance_report", { p_from: `${from}T00:00:00Z`, p_to: `${to}T00:00:00Z` });
    if (e) { setError(/ATTENDANCE_ADMIN_ONLY/.test(e.message) ? "Only administrators can see the attendance report." : "The report could not be loaded. Try again."); setRows([]); return; }
    setRows((data ?? []) as AttRow[]);
  }, [from, to]);
  useEffect(() => { void load(); }, [load]);
  const groups = useMemo(() => byMeeting(rows ?? []), [rows]); const people = useMemo(() => byPerson(rows ?? []), [rows]);
  const download = () => { const url = URL.createObjectURL(new Blob(["﻿" + toCsv(rows ?? [])], { type: "text/csv;charset=utf-8" })); const a = document.createElement("a"); a.href = url; a.download = `attendance-${from}-to-${to}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  return (
    <div className="min-h-screen bg-slate-50" data-testid="attendance-page">
      <header className="border-b bg-white px-4 py-3"><div className="mx-auto flex max-w-4xl items-center gap-3"><ClipboardList className="h-5 w-5 text-indigo-600" /><h1 className="font-serif text-xl">Meeting attendance</h1><Link className="ml-auto text-sm underline" to="/dashboard/admin">Back to your desk</Link></div></header>
      <main className="mx-auto max-w-4xl space-y-4 p-4">
        <p className="text-sm text-slate-600">Recorded by the system from the meeting room itself: who came in, when, and for how many minutes. Times are in UTC. The record stays even if the host deletes the meeting.</p>
        <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-white p-3 text-sm">
          <label>From<input data-testid="att-from" type="date" className="block rounded border p-2" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>To<input data-testid="att-to" type="date" className="block rounded border p-2" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <button data-testid="att-csv" disabled={!rows?.length} className="rounded bg-indigo-600 px-4 py-2 font-semibold text-white disabled:opacity-50" onClick={download}>Download as a spreadsheet</button>
          <div className="ml-auto flex gap-2"><button data-testid="att-tab-meetings" className={`rounded px-3 py-1 ${tab === "meetings" ? "bg-slate-800 text-white" : "bg-slate-100"}`} onClick={() => setTab("meetings")}>By meeting</button><button data-testid="att-tab-people" className={`rounded px-3 py-1 ${tab === "people" ? "bg-slate-800 text-white" : "bg-slate-100"}`} onClick={() => setTab("people")}>By person</button></div>
        </div>
        {error && <p role="alert" data-testid="att-error" className="text-sm text-red-700">{error}</p>}
        {rows === null && <p className="text-sm text-slate-600">Loading…</p>}
        {rows && rows.length === 0 && !error && <p className="text-sm text-slate-600" data-testid="att-empty">No attendance recorded in this period.</p>}
        {tab === "meetings" && groups.map((g) => (
          <section key={g.meeting_id} data-testid="att-meeting" data-meeting-id={g.meeting_id} className="rounded-lg border bg-white p-3 text-sm">
            <h2 className="font-semibold">{g.title} <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs font-normal">{KIND_LABEL[g.kind as keyof typeof KIND_LABEL] ?? g.kind}</span></h2>
            <div className="text-xs text-slate-500">{when(g.held_at)} · {g.people.length} present</div>
            <ul className="mt-2 divide-y">{g.people.map((p) => <li key={p.person_id} data-testid="att-person" className="flex flex-wrap gap-x-3 py-1"><span className="font-medium">{p.display_name}</span><span className="text-slate-500">{p.member_role === "host" ? "host" : p.is_guest ? "guest, no account" : "attended"}</span><span className="ml-auto text-slate-600">{new Date(p.first_joined_at).toLocaleTimeString()} to {new Date(p.left_at).toLocaleTimeString()} · {p.minutes} min</span></li>)}</ul>
          </section>))}
        {tab === "people" && people.length > 0 && (
          <table className="w-full rounded-lg border bg-white text-sm" data-testid="att-people-table"><thead><tr className="border-b text-left"><th className="p-2">Person</th><th className="p-2">Meetings attended</th><th className="p-2">Minutes</th><th className="p-2">Last</th></tr></thead>
            <tbody>{people.map((p) => <tr key={p.person_id} data-testid="att-total" className="border-b last:border-0"><td className="p-2">{p.name}{p.is_guest ? " (guest)" : ""}</td><td className="p-2">{p.meetings}</td><td className="p-2">{p.minutes}</td><td className="p-2">{new Date(p.last).toLocaleDateString()}</td></tr>)}</tbody></table>)}
      </main>
    </div>
  );
}

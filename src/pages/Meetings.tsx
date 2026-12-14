import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, Trash2, Video } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { KIND_HELP, KIND_LABEL, displayName, explain, kindsFor, meetingLink, type MeetingKind } from "@/lib/meeting/logic";

const db = supabase as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
interface Row { meeting_id: string; kind: MeetingKind; title: string; host_id: string; status: "open" | "ended"; created_at: string }
interface Invitable { user_id: string; label: string; role: string }
const DESK: Record<string, string> = { admin: "/dashboard/admin", mentor: "/dashboard/mentor", candidate: "/dashboard/candidate", employer: "/dashboard/employer", school_admin: "/dashboard/school" };

export default function Meetings() {
  const { user, profile } = useAuth();
  const myId = user?.id ?? "";
  const kinds = kindsFor(profile?.role);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [kind, setKind] = useState<MeetingKind | "">("");
  const [title, setTitle] = useState("");
  const [options, setOptions] = useState<Invitable[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await db.from("meetings").select("meeting_id,kind,title,host_id,status,created_at").order("created_at", { ascending: false });
    setRows(data ?? []);
  }, []);
  useEffect(() => { if (myId) void load(); }, [myId, load]);
  useEffect(() => { if (!kind && kinds.length === 1) setKind(kinds[0]); }, [kinds.join(), kind]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setChosen(new Set()); setOptions([]);
    if (!kind) return;
    let live = true;
    db.rpc("meeting_invitable", { p_kind: kind }).then(({ data }) => { if (live) setOptions((data ?? []) as Invitable[]); });
    return () => { live = false; };
  }, [kind]);

  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else if (n.size < 5 && (kind !== "mentor_candidate" || n.size < 1)) n.add(id); return n; });
  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    if (!kind) return setError("Choose the kind of meeting.");
    setBusy(true);
    const { data, error: err } = await db.rpc("meeting_create", { p_kind: kind, p_title: title, p_invitees: [...chosen] });
    setBusy(false);
    if (err) return setError(explain(err.message));
    setTitle(""); setChosen(new Set()); toast.success("Meeting created"); await load();
    window.location.assign(`/meet/${data}`);
  };
  const act = async (fn: string, id: string, ok: string) => { const { error: err } = await db.rpc(fn, { p_meeting: id }); if (err) toast.error(explain(err.message)); else { toast.success(ok); await load(); } };

  const open = (rows ?? []).filter((r) => r.status === "open"), ended = (rows ?? []).filter((r) => r.status === "ended");
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900" data-testid="meetings-page">
      <header className="flex items-center gap-4 border-b bg-white px-6 py-3">
        <Video className="h-5 w-5 text-indigo-600" /><h1 className="font-serif text-xl">Meetings</h1>
        <Link className="ml-auto text-sm underline" to={DESK[profile?.role ?? ""] ?? "/"}>Back to your desk</Link>
      </header>
      <main className="mx-auto max-w-3xl space-y-8 p-6">
        {kinds.length > 0 && (
          <section aria-labelledby="mt-new" className="space-y-3 rounded-lg border bg-white p-4">
            <h2 id="mt-new" className="font-semibold">Start a meeting</h2>
            <form onSubmit={create} className="space-y-3">
              {kinds.length > 1 && <label className="block text-sm"><span className="mb-1 block font-medium">Kind</span>
                <select data-testid="mt-kind" value={kind} onChange={(e) => setKind(e.target.value as MeetingKind)} className="w-full rounded border p-2"><option value="">Choose…</option>{kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></label>}
              {kind && <p className="text-sm text-slate-600">{KIND_HELP[kind]}</p>}
              <label className="block text-sm"><span className="mb-1 block font-medium">Title</span><input data-testid="mt-title" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} className="w-full rounded border p-2" /></label>
              <fieldset className="text-sm"><legend className="mb-1 font-medium">Who to meet {kind === "mentor_candidate" ? "(one person)" : "(up to five)"}</legend>
                {kind && options.length === 0 && <p className="text-slate-600">No one is available for this kind of meeting yet.</p>}
                <ul className="max-h-48 space-y-1 overflow-y-auto" data-testid="mt-people">
                  {options.map((o) => <li key={o.user_id}><label className="flex items-center gap-2"><input type="checkbox" data-testid={`mt-person-${o.user_id}`} checked={chosen.has(o.user_id)} onChange={() => toggle(o.user_id)} />{o.label}<span className="text-xs text-slate-500">{o.role}</span></label></li>)}
                </ul></fieldset>
              {error && <p role="alert" data-testid="mt-error" className="text-sm text-red-700">{error}</p>}
              <button data-testid="mt-create" disabled={busy || !kind} className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Create and open</button>
            </form>
          </section>)}

        <List title="Open meetings" rows={open} myId={myId} empty="No open meetings.">
          {(r) => <><Link data-testid={`mt-open-${r.meeting_id}`} to={`/meet/${r.meeting_id}`} className="rounded bg-indigo-600 px-3 py-1 text-xs font-semibold text-white">Join</Link>
            <button className="text-xs underline" onClick={() => { void navigator.clipboard?.writeText(meetingLink(window.location.origin, r.meeting_id)); toast("Link copied"); }}><Copy className="mr-1 inline h-3 w-3" />Copy link</button>
            {r.host_id === myId && <button data-testid={`mt-end-${r.meeting_id}`} className="text-xs underline" onClick={() => act("meeting_end", r.meeting_id, "Meeting ended")}>End</button>}</>}
        </List>
        <List title="Ended" rows={ended} myId={myId} empty="Nothing here yet.">
          {(r) => r.host_id === myId ? <button data-testid={`mt-delete-${r.meeting_id}`} className="text-xs text-red-700 underline" onClick={() => act("meeting_delete", r.meeting_id, "Meeting deleted")}><Trash2 className="mr-1 inline h-3 w-3" />Delete</button> : null}
        </List>
      </main>
    </div>
  );
}

function List({ title, rows, empty, myId, children }: { title: string; rows: Row[]; empty: string; myId: string; children: (r: Row) => React.ReactNode }) {
  return (
    <section className="space-y-2"><h2 className="font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="text-sm text-slate-600">{empty}</p> : (
        <ul className="divide-y rounded-lg border bg-white">{rows.map((r) => (
          <li key={r.meeting_id} data-testid="mt-row" className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <span className="font-medium">{r.title}</span><span className="rounded bg-slate-100 px-2 py-0.5 text-xs">{KIND_LABEL[r.kind]}</span>
            <span className="text-xs text-slate-500">{new Date(r.created_at).toLocaleString()}{r.host_id === myId ? " · you started it" : ""}</span>
            <span className="ml-auto flex items-center gap-3">{children(r)}</span>
          </li>))}</ul>)}
    </section>
  );
}

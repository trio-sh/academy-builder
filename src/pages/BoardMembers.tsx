import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Trash2, Users } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

const db = supabase as unknown as { rpc: (f: string, a?: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
interface Member { user_id: string; label: string; email: string; role: string; added_at: string }
const say = (m: string) => (/BOARD_PERSON_NOT_FOUND/.test(m) ? "No active account has that email address. The person must sign up first." : /BOARD_EMAIL_INVALID/.test(m) ? "Type the email address of their account." : /BOARD_ADMIN_ONLY/.test(m) ? "Only an administrator can change the board." : "That did not work. Try again.");

/** administrators choose who is on the board besides themselves; a board member can use board meetings and the Board forum and nothing else of an administrator's */
export default function BoardMembers() {
  const [rows, setRows] = useState<Member[] | null>(null);
  const [email, setEmail] = useState(""); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => { const { data } = await db.rpc("board_member_list"); setRows((data ?? []) as Member[]); }, []);
  useEffect(() => { void load(); }, [load]);
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); if (!email.trim()) return; setBusy(true); setMsg(null);
    const { error } = await db.rpc("board_member_add", { p_email: email.trim() }); setBusy(false);
    if (error) { setMsg(say(error.message)); return; }
    setEmail(""); toast.success("Added to the board"); await load();
  };
  const remove = async (m: Member) => {
    if (!window.confirm(`Take ${m.label} off the board? They lose the Board forum and any board meeting that has not happened yet.`)) return;
    const { error } = await db.rpc("board_member_remove", { p_user: m.user_id }); if (error) return toast.error(say(error.message));
    toast.success("Removed from the board"); await load();
  };
  return (
    <div className="min-h-screen bg-slate-50" data-testid="board-members-page">
      <header className="border-b bg-white px-4 py-3"><div className="mx-auto flex max-w-3xl items-center gap-3"><Users className="h-5 w-5 text-indigo-600" /><h1 className="font-serif text-xl">Board members</h1><Link className="ml-auto text-sm underline" to="/dashboard/admin">Back to your desk</Link></div></header>
      <main className="mx-auto max-w-3xl space-y-4 p-4">
        <p className="text-sm text-slate-600">Administrators are always on the board. Add anyone else here by the email address of their account. They can then start and join board meetings and use the Board forum. They do not become administrators and see nothing else of the administrator's.</p>
        <form onSubmit={add} className="flex flex-wrap items-center gap-2 rounded-lg border bg-white p-3">
          <input data-testid="bm-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email address of their account" className="min-w-0 flex-1 rounded border p-2 text-sm" aria-label="Email address of their account" />
          <button data-testid="bm-add" disabled={busy || !email.trim()} className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Add to the board</button>
          {msg && <p role="alert" data-testid="bm-error" className="w-full text-sm text-red-700">{msg}</p>}
        </form>
        {rows === null && <p className="text-sm text-slate-600">Loading…</p>}
        {rows && rows.length === 0 && <p className="text-sm text-slate-600" data-testid="bm-empty">No one has been added yet. Only administrators are on the board.</p>}
        <ul className="space-y-2">
          {(rows ?? []).map((m) => (
            <li key={m.user_id} data-testid="bm-row" className="flex items-center gap-3 rounded-lg border bg-white p-3 text-sm">
              <div className="min-w-0 flex-1"><div className="font-medium">{m.label}</div><div className="truncate text-xs text-slate-500">{m.email} · {m.role}</div></div>
              <button data-testid="bm-remove" aria-label={`Remove ${m.label}`} className="rounded p-2 text-slate-500 hover:bg-slate-100" onClick={() => void remove(m)}><Trash2 className="h-4 w-4" /></button>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { MessagesSquare, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { ensureRealtimeAuth } from "@/lib/meeting/session";
import { useIsBoard } from "@/lib/meeting/useIsBoard";

const db = supabase as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
interface Post { post_id: number; parent_id: number | null; author_id: string | null; kind: "post" | "meeting_summary"; meeting_id: string | null; title: string | null; body: string; created_at: string }
const say = (m: string) => (/FORUM_ADMIN_ONLY/.test(m) ? "Only the board can use the Board forum." : /FORUM_AUTHOR_ONLY/.test(m) ? "You can only delete your own posts." : /FORUM_POST_INVALID/.test(m) ? "Write something, up to 8000 characters." : "That did not work. Try again.");

/** the Board forum: the board only (administrators and the board members they added). Meeting notes from board meetings are posted here by themselves. */
export default function BoardForum() {
  const { user } = useAuth();
  const onBoard = useIsBoard(user?.id);
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [draft, setDraft] = useState(""); const [title, setTitle] = useState("");
  const [replyTo, setReplyTo] = useState<number | null>(null); const [reply, setReply] = useState("");
  const load = useCallback(async () => {
    const { data } = await db.from("board_forum_posts").select("post_id,parent_id,author_id,kind,meeting_id,title,body,created_at").order("post_id", { ascending: false }).limit(300);
    const rows = (data ?? []) as Post[]; setPosts(rows);
    const ids = [...new Set(rows.map((r) => r.author_id).filter(Boolean))] as string[];
    if (ids.length) { const { data: p } = await db.rpc("board_roster", {}); setNames(new Map(((p ?? []) as { user_id: string; label: string }[]).map((x) => [x.user_id, x.label]))); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    let on = true; let ch: ReturnType<typeof supabase.channel> | null = null;
    void ensureRealtimeAuth(supabase).then(() => { if (!on) return; ch = supabase.channel("board-forum").on("postgres_changes" as any, { event: "INSERT", schema: "public", table: "board_forum_posts" }, () => void load()).subscribe(); });
    return () => { on = false; if (ch) void supabase.removeChannel(ch); };
  }, [load]);
  const post = async (body: string, parent: number | null, t: string | null) => {
    const { error } = await db.rpc("board_forum_post", { p_channel: "general", p_body: body, p_parent: parent, p_title: t });
    if (error) return toast.error(say(error.message));
    await load(); return true;
  };
  const del = async (id: number) => { if (!window.confirm("Delete this post?")) return; const { error } = await db.rpc("board_forum_delete", { p_post: id }); if (error) toast.error(say(error.message)); else await load(); };
  const top = (posts ?? []).filter((p) => !p.parent_id); const repliesOf = (id: number) => (posts ?? []).filter((p) => p.parent_id === id).sort((a, b) => a.post_id - b.post_id);
  const who = (p: Post) => (p.kind === "meeting_summary" ? "Meeting notes (automatic)" : p.author_id ? names.get(p.author_id) ?? "Board member" : "Board member");
  if (onBoard === null) return <div className="min-h-screen bg-slate-50 p-6 text-sm text-slate-600">Loading…</div>;
  if (!onBoard) return <div className="min-h-screen bg-slate-50 p-6" data-testid="board-forum-closed"><p className="text-sm text-slate-700">The Board forum is for the board. <Link className="underline" to="/">Back</Link></p></div>;
  return (
    <div className="min-h-screen bg-slate-50" data-testid="board-forum">
      <header className="border-b bg-white px-4 py-3"><div className="mx-auto flex max-w-3xl items-center gap-3"><MessagesSquare className="h-5 w-5 text-indigo-600" /><h1 className="text-lg font-semibold">Board forum</h1><span className="rounded bg-slate-100 px-2 py-0.5 text-xs">General</span><Link to="/dashboard/admin" className="ml-auto text-sm underline">Back to the dashboard</Link></div></header>
      <main className="mx-auto max-w-3xl space-y-4 p-4">
        <p className="text-sm text-slate-600">Only the board can see this. Notes from board meetings are posted here automatically after each meeting.</p>
        <form className="space-y-2 rounded-lg border bg-white p-3" onSubmit={async (e) => { e.preventDefault(); if (!draft.trim()) return; if (await post(draft, null, title.trim() || null)) { setDraft(""); setTitle(""); } }}>
          <input data-testid="forum-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" className="w-full rounded border p-2 text-sm" />
          <textarea data-testid="forum-draft" value={draft} maxLength={8000} onChange={(e) => setDraft(e.target.value)} rows={3} placeholder="Write to the board" className="w-full rounded border p-2 text-sm" />
          <button data-testid="forum-post" className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={!draft.trim()}>Post</button>
        </form>
        {posts === null && <p className="text-sm text-slate-600">Loading…</p>}
        {posts && top.length === 0 && <p className="text-sm text-slate-600" data-testid="forum-empty">No posts yet.</p>}
        <ul className="space-y-3">
          {top.map((p) => (
            <li key={p.post_id} data-testid="forum-post-row" data-kind={p.kind} className={`rounded-lg border bg-white p-3 text-sm ${p.kind === "meeting_summary" ? "border-indigo-300" : ""}`}>
              {p.title && <h2 className="font-semibold">{p.title}</h2>}
              <div className="text-xs text-slate-500">{who(p)} · {new Date(p.created_at).toLocaleString()}{p.meeting_id && <> · <Link className="underline" to={`/meet/${p.meeting_id}`}>the meeting and its transcript</Link></>}</div>
              <p className="mt-2 whitespace-pre-wrap">{p.body}</p>
              <ul className="mt-2 space-y-2 border-l pl-3">{repliesOf(p.post_id).map((r) => <li key={r.post_id} data-testid="forum-reply"><div className="text-xs text-slate-500">{who(r)} · {new Date(r.created_at).toLocaleString()}{r.author_id === user?.id && <button className="ml-2 text-red-700 underline" onClick={() => del(r.post_id)}>delete</button>}</div><p className="whitespace-pre-wrap">{r.body}</p></li>)}</ul>
              <div className="mt-2 flex gap-3 text-xs">
                <button data-testid={`forum-reply-open-${p.post_id}`} className="underline" onClick={() => { setReplyTo(replyTo === p.post_id ? null : p.post_id); setReply(""); }}>Reply</button>
                {(p.author_id === user?.id || p.kind === "meeting_summary") && <button className="flex items-center gap-1 text-red-700 underline" onClick={() => del(p.post_id)}><Trash2 className="h-3 w-3" />Delete</button>}
              </div>
              {replyTo === p.post_id && (
                <form className="mt-2 flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (reply.trim() && (await post(reply, p.post_id, null))) { setReply(""); setReplyTo(null); } }}>
                  <input data-testid="forum-reply-input" value={reply} maxLength={8000} onChange={(e) => setReply(e.target.value)} className="min-w-0 flex-1 rounded border p-2 text-sm" placeholder="Write a reply" />
                  <button data-testid="forum-reply-send" className="rounded bg-indigo-600 px-3 text-sm font-semibold text-white">Send</button>
                </form>)}
            </li>))}
        </ul>
      </main>
    </div>
  );
}

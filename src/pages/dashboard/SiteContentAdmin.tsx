import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

const db = supabase as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
interface Row { page_path: string; content_key: string; kind: string; original: string; value: string; published_at?: string; updated_at?: string; revert?: boolean }
interface Hist { history_id: number; page_path: string; content_key: string; kind: string; original: string; value: string | null; action: string; created_at: string }

const clip = (s: string | null, n = 70) => (s === null ? "(the page's own wording)" : s.length > n ? s.slice(0, n) + "…" : s);
const when = (t?: string) => (t ? new Date(t).toLocaleString() : "");

export default function SiteContentAdmin() {
  const [drafts, setDrafts] = useState<Row[]>([]);
  const [live, setLive] = useState<Row[]>([]);
  const [history, setHistory] = useState<Hist[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [d, l, h] = await Promise.all([
      db.from("site_content_draft").select("*").order("page_path"),
      db.from("site_content").select("*").order("page_path"),
      db.from("site_content_history").select("*").order("history_id", { ascending: false }).limit(100),
    ]);
    setDrafts(d.data ?? []); setLive(l.data ?? []); setHistory(h.data ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: string, args: Record<string, unknown>, ok: string) => {
    setBusy(true); const { error } = await db.rpc(fn, args); setBusy(false);
    if (error) toast.error(error.message); else { toast.success(ok); await load(); }
  };

  return (
    <div className="space-y-10" data-testid="site-content-admin">
      <header className="space-y-2">
        <h1 className="font-serif text-3xl">Site content</h1>
        <p className="max-w-3xl text-muted-foreground">
          Change the wording, images, links and sections of any public page without a developer. Open the page while signed in as an administrator and choose <strong>Edit this page</strong>;
          click what you want to change, save it to a draft, then publish. Every change is recorded here and any of them can be undone.
        </p>
        <div className="flex flex-wrap gap-3 text-sm">{["/", "/platform", "/employers", "/schools", "/about", "/help", "/contact"].map((p) => <Link key={p} className="underline" to={p}>{p}</Link>)}</div>
      </header>

      <section aria-labelledby="sc-drafts" className="space-y-3">
        <div className="flex items-center gap-3">
          <h2 id="sc-drafts" className="font-serif text-xl">Unpublished drafts ({drafts.length})</h2>
          <button type="button" disabled={busy || !drafts.length} onClick={() => act("site_content_publish", { p_page: null }, "Drafts published")} className="rounded bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-40" data-testid="sc-publish-all">Publish all pages</button>
        </div>
        {drafts.length === 0 ? <p className="text-sm text-muted-foreground">No drafts waiting.</p> : (
          <ul className="divide-y rounded border">{drafts.map((r) => (
            <li key={r.page_path + r.content_key} className="flex flex-wrap items-center gap-3 p-3 text-sm">
              <code>{r.page_path}</code><span className="rounded bg-muted px-2 py-0.5">{r.kind}</span>
              <span className="text-muted-foreground">{clip(r.original)} → <strong>{r.revert ? "back to the page's own wording" : clip(r.value)}</strong></span>
              <button type="button" disabled={busy} className="ml-auto underline" onClick={() => act("site_content_discard", { p_page: r.page_path, p_key: r.content_key }, "Draft discarded")}>Discard</button>
            </li>))}</ul>)}
      </section>

      <section aria-labelledby="sc-live" className="space-y-3">
        <h2 id="sc-live" className="font-serif text-xl">Published changes ({live.length})</h2>
        {live.length === 0 ? <p className="text-sm text-muted-foreground">Every public page is showing its own wording.</p> : (
          <ul className="divide-y rounded border">{live.map((r) => (
            <li key={r.page_path + r.content_key} className="flex flex-wrap items-center gap-3 p-3 text-sm" data-testid="sc-live-row">
              <code>{r.page_path}</code><span className="rounded bg-muted px-2 py-0.5">{r.kind}</span>
              <span className="text-muted-foreground">{clip(r.original)} → <strong>{clip(r.value)}</strong></span>
              <span className="text-xs text-muted-foreground">{when(r.published_at)}</span>
              <button type="button" disabled={busy} className="ml-auto underline" onClick={() => act("site_content_unpublish", { p_page: r.page_path, p_key: r.content_key }, "Taken off the page")}>Take off the page</button>
            </li>))}</ul>)}
      </section>

      <section aria-labelledby="sc-history" className="space-y-3">
        <h2 id="sc-history" className="font-serif text-xl">History</h2>
        {history.length === 0 ? <p className="text-sm text-muted-foreground">Nothing has been changed yet.</p> : (
          <ul className="divide-y rounded border">{history.map((h) => (
            <li key={h.history_id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
              <span className="w-20 font-medium">{h.action}</span><code>{h.page_path}</code><span className="rounded bg-muted px-2 py-0.5">{h.kind}</span>
              <span className="text-muted-foreground">{clip(h.original, 40)} → {clip(h.value, 50)}</span>
              <span className="text-xs text-muted-foreground">{when(h.created_at)}</span>
              <button type="button" disabled={busy} className="ml-auto underline" onClick={() => act("site_content_restore", { p_history_id: h.history_id }, "Version put back")}>Put this version back</button>
            </li>))}</ul>)}
      </section>
    </div>
  );
}

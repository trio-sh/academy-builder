import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { metaFor } from "@/lib/seo";
import { ACCEPT, BUCKET, checkImageFile, mediaName } from "@/lib/siteMedia";
import {
  applyChanges, checkValue, ensureStyle, isEditableText, isEditorUi, linkKey, imageKey, textKey, norm, originalAttr, originalText, sectionKeyOf, sectionsOf, type Change, type Changes, type Kind,
} from "@/lib/siteContent";

// the tables are newer than the generated types
const db = supabase as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };

const cache = new Map<string, { at: number; changes: Changes }>();
const toMap = (rows: Change[]): Changes => new Map(rows.map((r) => [r.content_key, r]));

async function loadPublished(path: string, force = false): Promise<Changes> {
  const hit = cache.get(path);
  if (!force && hit && Date.now() - hit.at < 30_000) return hit.changes;
  const { data, error } = await db.from("site_content").select("page_path,content_key,kind,original,value").eq("page_path", path);
  if (error || !data) return hit?.changes ?? new Map();   // if the changes cannot be read the page simply shows its own wording
  const changes = toMap(data as Change[]);
  cache.set(path, { at: Date.now(), changes });
  return changes;
}
async function loadDrafts(path: string): Promise<Changes> {
  const { data } = await db.from("site_content_draft").select("page_path,content_key,kind,original,value,revert").eq("page_path", path);
  return toMap((data ?? []) as Change[]);
}

interface Target { tn: Text | null; img: HTMLImageElement | null; a: HTMLAnchorElement | null; sec: ReturnType<typeof sectionsOf>[number] | null; x: number; y: number }

export default function SiteContentEngine() {
  const { pathname } = useLocation();
  const { profile } = useAuth();
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const enabled = metaFor(path).index;
  const isAdmin = profile?.role === "admin";
  const [published, setPublished] = useState<Changes>(new Map());
  const [drafts, setDrafts] = useState<Changes>(new Map());
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);

  useEffect(() => { setEditing(false); setTarget(null); }, [path]);
  useEffect(() => { let live = true; setPublished(cache.get(path)?.changes ?? new Map()); if (enabled) loadPublished(path).then((c) => live && setPublished(c)); return () => { live = false; }; }, [path, enabled]);
  const refreshDrafts = useCallback(async () => { if (isAdmin && enabled) setDrafts(await loadDrafts(path)); }, [isAdmin, enabled, path]);
  useEffect(() => { void refreshDrafts(); }, [refreshDrafts]);

  // what the page shows: what is published, and, while an administrator is editing, their drafts on top of it
  const effective = useMemo<Changes>(() => {
    if (!(editing && isAdmin)) return published;
    const m = new Map(published);
    for (const [k, d] of drafts) { if (d.revert) m.delete(k); else m.set(k, d); }
    return m;
  }, [published, drafts, editing, isAdmin]);

  // put the changes on the page, and again whenever the page changes under them
  const latest = useRef({ effective, editing });
  latest.current = { effective, editing };
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = () => { obs.disconnect(); applyChanges(document.body, latest.current.effective, { showHidden: latest.current.editing }); obs.observe(document.body, OBS); };
    const OBS: MutationObserverInit = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["src", "href"] };
    const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(apply, 60); });
    apply();
    return () => { clearTimeout(timer); obs.disconnect(); };
  }, [enabled, effective, editing, path]);

  // editing: hover outline and click to change
  useEffect(() => {
    if (!(editing && enabled && isAdmin)) return;
    ensureStyle(document);
    let hover: Element | null = null;
    const clear = () => { hover?.removeAttribute("data-cms-hover"); hover = null; };
    const onMove = (e: MouseEvent) => {
      const el = e.target as Element;
      if (isEditorUi(el)) return clear();
      const pick = el.closest("a, img") ?? el;
      if (pick !== hover) { clear(); hover = pick; hover.setAttribute("data-cms-hover", ""); }
    };
    const onClick = (e: MouseEvent) => {
      const el = e.target as Element;
      if (isEditorUi(el)) return;
      e.preventDefault(); e.stopPropagation();
      const d = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null; caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node } | null };
      const node = d.caretRangeFromPoint?.(e.clientX, e.clientY)?.startContainer ?? d.caretPositionFromPoint?.(e.clientX, e.clientY)?.offsetNode ?? null;
      const tn = node && node.nodeType === Node.TEXT_NODE && isEditableText(node as Text) && (node as Text).parentElement?.contains(el) ? (node as Text) : null;
      const sec = sectionsOf(document.body).find((s) => s.el.contains(el)) ?? null;
      setTarget({ tn, img: el.closest("img"), a: el.closest("a"), sec, x: e.clientX, y: e.clientY });
    };
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    return () => { document.removeEventListener("mousemove", onMove, true); document.removeEventListener("click", onClick, true); clear(); };
  }, [editing, enabled, isAdmin]);

  const saveDraft = async (rows: { key: string; kind: Kind; original: string; value: string; revert: boolean }[]) => {
    for (const r of rows) {
      const { error } = await db.rpc("site_content_save_draft", { p_page: path, p_key: r.key, p_kind: r.kind, p_original: r.original, p_value: r.value, p_revert: r.revert });
      if (error) { toast.error(error.message.includes("WORDING") ? "That wording is not allowed here." : error.message); return false; }
    }
    await refreshDrafts();
    return true;
  };
  const publish = async () => {
    setBusy(true);
    const { data, error } = await db.rpc("site_content_publish", { p_page: path });
    setBusy(false);
    if (error) return void toast.error(error.message);
    toast.success(`${data} change${data === 1 ? "" : "s"} published`);
    cache.delete(path); setPublished(await loadPublished(path, true)); await refreshDrafts();
  };
  const discard = async () => {
    setBusy(true);
    const { error } = await db.rpc("site_content_discard", { p_page: path, p_key: null });
    setBusy(false);
    if (error) return void toast.error(error.message);
    await refreshDrafts();
  };

  if (!(isAdmin && enabled)) return null;
  return (
    <div data-cms-ignore id="cms-ui">
      {!editing ? (
        <button type="button" data-testid="cms-edit-toggle" onClick={() => setEditing(true)}
          className="fixed bottom-4 right-4 z-[9999] rounded-full bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-lg hover:bg-indigo-500">
          Edit this page
        </button>
      ) : (
        <div data-testid="cms-bar" className="fixed bottom-4 left-1/2 z-[9999] flex w-[min(96vw,56rem)] -translate-x-1/2 flex-wrap items-center gap-3 rounded-lg border border-indigo-300 bg-white p-3 text-sm text-slate-900 shadow-2xl">
          <span className="font-semibold">Editing {path}</span>
          <span className="text-slate-600">Click any wording, image, link or section.</span>
          <span data-testid="cms-count" className="ml-auto rounded bg-amber-100 px-2 py-1 font-medium text-amber-900">{drafts.size} unpublished {drafts.size === 1 ? "change" : "changes"}</span>
          <button type="button" data-testid="cms-publish" disabled={busy || drafts.size === 0} onClick={publish} className="rounded bg-indigo-600 px-3 py-1.5 font-semibold text-white disabled:opacity-40">Publish</button>
          <button type="button" data-testid="cms-discard" disabled={busy || drafts.size === 0} onClick={discard} className="rounded border border-slate-300 px-3 py-1.5 disabled:opacity-40">Discard</button>
          <button type="button" data-testid="cms-done" onClick={() => { setEditing(false); setTarget(null); }} className="rounded border border-slate-300 px-3 py-1.5">Done</button>
          <Link to="/dashboard/admin/site-content" className="text-indigo-700 underline">History</Link>
        </div>
      )}
      {editing && target && <EditPopover key={`${target.x}-${target.y}`} target={target} effective={effective} onClose={() => setTarget(null)} onSave={async (rows) => { if (await saveDraft(rows)) setTarget(null); }} />}
    </div>
  );
}

function EditPopover({ target, effective, onClose, onSave }: { target: Target; effective: Changes; onClose: () => void; onSave: (rows: { key: string; kind: Kind; original: string; value: string; revert: boolean }[]) => Promise<void> }) {
  const { tn, img, a, sec } = target;
  const textOrig = tn ? norm(originalText(tn)) : "";
  const linkOrig = a ? originalAttr(a, "href") ?? "" : "";
  const imgOrig = img ? originalAttr(img, "src") ?? "" : "";
  const secKey = sec ? sectionKeyOf(sec) : "";
  const [text, setText] = useState(tn ? norm(tn.nodeValue ?? "") : "");
  const [link, setLink] = useState(a?.getAttribute("href") ?? "");
  const [image, setImage] = useState(img?.getAttribute("src") ?? "");
  const [hide, setHide] = useState(sec ? effective.get(secKey)?.kind === "hide" : false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [library, setLibrary] = useState<string[]>([]);
  const publicUrl = (name: string) => supabase.storage.from(BUCKET).getPublicUrl(name).data.publicUrl;
  const loadLibrary = useCallback(async () => {
    const { data } = await supabase.storage.from(BUCKET).list("", { limit: 24, sortBy: { column: "created_at", order: "desc" } });
    setLibrary((data ?? []).filter((o) => o.name && !o.name.startsWith(".")).map((o) => o.name));
  }, []);
  useEffect(() => { if (img) void loadLibrary(); }, [img, loadLibrary]);
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError(null); setUploaded(null); setUploading(true);
    try {
      const { problem, kind } = await checkImageFile(file);
      if (problem || !kind) return setError(problem);
      const name = mediaName(file.name, kind, Date.now(), Math.random().toString(36).slice(2, 8));
      const { error: err } = await supabase.storage.from(BUCKET).upload(name, file, { contentType: kind, cacheControl: "31536000", upsert: false });
      if (err) return setError(/security|policy|not allowed|unauthor/i.test(err.message) ? "Only an administrator can upload pictures." : `The picture could not be uploaded: ${err.message}`);
      setImage(publicUrl(name)); setUploaded(name); void loadLibrary();
    } finally { setUploading(false); }
  };
  const wasHidden = sec ? effective.get(secKey)?.kind === "hide" : false;

  const submit = async () => {
    const rows: { key: string; kind: Kind; original: string; value: string; revert: boolean }[] = [];
    if (tn && text !== norm(tn.nodeValue ?? "")) rows.push({ key: textKey(textOrig), kind: "text", original: textOrig, value: text, revert: text === textOrig });
    if (a && link !== (a.getAttribute("href") ?? "")) rows.push({ key: linkKey(linkOrig), kind: "link", original: linkOrig, value: link, revert: link === linkOrig });
    if (img && image !== (img.getAttribute("src") ?? "")) rows.push({ key: imageKey(imgOrig), kind: "image", original: imgOrig, value: image, revert: image === imgOrig });
    if (sec && hide !== wasHidden) rows.push({ key: secKey, kind: "hide", original: sec.label, value: "hidden", revert: !hide });
    for (const r of rows) { if (r.revert) continue; const problem = checkValue(r.kind, r.value); if (problem) return setError(problem); }
    if (!rows.length) return onClose();
    setSaving(true); await onSave(rows); setSaving(false);
  };

  const left = Math.min(Math.max(8, target.x), window.innerWidth - 400), top = Math.min(Math.max(8, target.y + 12), window.innerHeight - 420);
  const field = "w-full rounded border border-slate-300 bg-white p-2 text-sm text-slate-900";
  return (
    <div data-testid="cms-popover" role="dialog" aria-label="Change this page" style={{ left, top: img ? 8 : top }} className="fixed z-[10000] max-h-[88vh] w-[24rem] space-y-3 overflow-y-auto rounded-lg border border-indigo-300 bg-white p-4 text-sm text-slate-900 shadow-2xl">
      {tn && (<label className="block"><span className="mb-1 block font-semibold">Wording</span>
        <textarea data-testid="cms-text" className={field} rows={Math.min(8, Math.max(2, Math.ceil(text.length / 40)))} value={text} onChange={(e) => setText(e.target.value)} />
        {text !== textOrig && <button type="button" className="mt-1 text-xs text-indigo-700 underline" onClick={() => setText(textOrig)}>Use the page's own wording</button>}</label>)}
      {a && (<label className="block"><span className="mb-1 block font-semibold">Where this link goes</span>
        <input data-testid="cms-link" className={field} value={link} onChange={(e) => setLink(e.target.value)} />
        {link !== linkOrig && <button type="button" className="mt-1 text-xs text-indigo-700 underline" onClick={() => setLink(linkOrig)}>Use the page's own link</button>}</label>)}
      {img && (
        <div className="space-y-2">
          <label className="block"><span className="mb-1 block font-semibold">Image</span>
            <img src={image} alt="" data-testid="cms-image-preview" className="mb-2 max-h-32 max-w-full rounded border border-slate-200 object-contain" />
            <span className="mb-1 block text-xs text-slate-600">Upload a picture (JPEG, PNG, GIF or WebP, up to 5 MB):</span>
            <input data-testid="cms-upload" type="file" accept={ACCEPT} disabled={uploading} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} className="block w-full text-xs" />
          </label>
          {uploading && <p data-testid="cms-uploading" className="text-xs text-slate-600">Uploading…</p>}
          {uploaded && <p data-testid="cms-uploaded" className="text-xs text-emerald-700">Uploaded. Choose "Save to draft" to use it on this page.</p>}
          {library.length > 0 && (
            <div>
              <span className="mb-1 block text-xs text-slate-600">Or choose one already uploaded:</span>
              <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto" data-testid="cms-library">
                {library.map((n) => (
                  <button key={n} type="button" title={n} onClick={() => { setImage(publicUrl(n)); setUploaded(null); }} className="h-10 w-10 overflow-hidden rounded border border-slate-300">
                    <img src={publicUrl(n)} alt={n} className="h-full w-full object-cover" />
                  </button>))}
              </div>
            </div>)}
          <label className="block"><span className="mb-1 block text-xs text-slate-600">Or an image address</span>
            <input data-testid="cms-image" className={field} value={image} onChange={(e) => setImage(e.target.value)} /></label>
          {image !== imgOrig && <button type="button" className="text-xs text-indigo-700 underline" onClick={() => setImage(imgOrig)}>Use the page's own image</button>}
        </div>)}
      {sec && (<label className="flex items-center gap-2"><input data-testid="cms-hide" type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} /><span>Hide the whole section "{sec.label.slice(0, 40)}"</span></label>)}
      {!tn && !a && !img && !sec && <p>Nothing here can be changed.</p>}
      {error && <p data-testid="cms-error" role="alert" className="text-red-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="rounded border border-slate-300 px-3 py-1.5" onClick={onClose}>Cancel</button>
        <button type="button" data-testid="cms-save" disabled={saving} className="rounded bg-indigo-600 px-3 py-1.5 font-semibold text-white disabled:opacity-40" onClick={submit}>Save to draft</button>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { AdCard } from "@/components/ads/AdCard";
import "@/components/ads/ads.css";
import { forgetAds } from "@/lib/ads/service";
import { adProblems, ctrOf, emptyForm, explain, fromRow, percent, standing, toPayload, totalsByAd, type AdForm, type AdRow, type CountRow } from "@/lib/ads/form";
import { PLACEMENTS, SLOTS, TOPICS, TOPIC_LABEL } from "@/lib/ads/topics";
import { ACCEPT, BUCKET, checkImageFile, mediaName } from "@/lib/siteMedia";

// the tables and functions are newer than the generated types
const db = supabase as unknown as { from: (t: string) => any; rpc: (f: string, a?: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }>; storage: { from: (b: string) => any } };

const input = "w-full rounded border border-foreground/30 bg-background px-2 py-1.5 text-sm";
const label = "block text-xs font-medium uppercase tracking-wide text-foreground/70";

function Field({ name, title, problem, children }: { name: string; title: string; problem?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1" data-field={name}>
      <label className={label}>{title}</label>
      {children}
      {problem && <p className="text-xs text-red-700" role="alert" data-testid={`ad-problem-${name}`}>{problem}</p>}
    </div>
  );
}

export default function AdsAdmin() {
  const [rows, setRows] = useState<AdRow[]>([]);
  const [totals, setTotals] = useState<Map<string, { views: number; clicks: number }>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<AdForm | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ id: string; rows: CountRow[] } | null>(null);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    const [a, t] = await Promise.all([db.from("ads").select("*").order("created_at", { ascending: false }), db.rpc("ad_totals")]);
    if (a.error) toast.error(explain(a.error.message));
    setRows((a.data ?? []) as AdRow[]);
    setTotals(new Map(((t.data ?? []) as { ad_id: string; views: number | string; clicks: number | string }[]).map((r) => [r.ad_id, { views: Number(r.views), clicks: Number(r.clicks) }])));
    setLoaded(true);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const problems = useMemo(() => (form ? adProblems(form) : {}), [form]);
  const set = <K extends keyof AdForm>(k: K, v: AdForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const toggle = (k: "topics" | "placements", v: string) => setForm((f) => (f ? { ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] } : f));
  const touched = () => { forgetAds(); };

  async function save() {
    setTried(true);
    if (!form || Object.keys(problems).length) return;
    setBusy(true);
    const { error } = await db.rpc("ad_save", { p: toPayload(form) });
    setBusy(false);
    if (error) { toast.error(explain(error.message)); return; }
    touched(); toast.success("Ad saved"); setForm(null); setTried(false); await load();
  }
  async function setStatus(id: string, status: string) {
    setBusy(true); const { error } = await db.rpc("ad_set_status", { p_ad: id, p_status: status }); setBusy(false);
    if (error) toast.error(explain(error.message)); else { touched(); toast.success(status === "active" ? "Ad is active" : "Ad paused"); await load(); }
  }
  async function remove(id: string) {
    setBusy(true); const { error } = await db.rpc("ad_delete", { p_ad: id }); setBusy(false); setConfirming(null);
    if (error) toast.error(explain(error.message)); else { touched(); toast.success("Ad deleted"); if (detail?.id === id) setDetail(null); await load(); }
  }
  async function showStats(id: string) {
    if (detail?.id === id) { setDetail(null); return; }
    const { data, error } = await db.from("ad_daily_counts").select("ad_id,day,placement,impressions,clicks").eq("ad_id", id).order("day", { ascending: false }).limit(500);
    if (error) toast.error(explain(error.message)); else setDetail({ id, rows: (data ?? []) as CountRow[] });
  }
  async function upload(file: File | undefined) {
    if (!file) return;
    const { problem, kind } = await checkImageFile(file);
    if (problem || !kind) { toast.error(problem ?? "That file cannot be used."); return; }
    const name = mediaName(file.name, kind, Date.now(), Math.random().toString(36).slice(2));
    const up = await db.storage.from(BUCKET).upload(name, file, { contentType: kind, upsert: false });
    if (up.error) { toast.error(up.error.message); return; }
    const { data } = db.storage.from(BUCKET).getPublicUrl(name);
    set("image_url", data.publicUrl); toast.success("Picture added. Describe it below.");
  }

  const f = form;
  return (
    <div className="space-y-8" data-testid="ads-admin">
      <header className="space-y-2">
        <h1 className="font-serif text-3xl">Ads</h1>
        <p className="max-w-3xl text-muted-foreground">
          The 3rd Academy's own promotions on its public pages: a small card in a reserved space on the page, and a small pop-up that closes by itself (once a visit, never over a form).
          Only views and clicks are counted, per ad and place and day. No cookie, no person, nothing sent to anyone else. An ad shows only while it is <strong>active</strong>, inside its dates and under its caps.
        </p>
        {!f && <button type="button" onClick={() => { setForm(emptyForm()); setTried(false); }} className="rounded bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white" data-testid="ads-new">New ad</button>}
      </header>

      {f && (
        <section aria-labelledby="ad-editor" className="space-y-5 rounded border border-foreground/25 p-4" data-testid="ad-editor">
          <h2 id="ad-editor" className="font-serif text-xl">{f.ad_id ? "Change this ad" : "New ad"}</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <Field name="headline" title="Headline (up to 70)" problem={tried ? problems.headline : undefined}><input className={input} value={f.headline} onChange={(e) => set("headline", e.target.value)} maxLength={70} data-testid="ad-field-headline" /></Field>
            <Field name="button_label" title="Button (up to 28)" problem={tried ? problems.button_label : undefined}><input className={input} value={f.button_label} onChange={(e) => set("button_label", e.target.value)} maxLength={28} data-testid="ad-field-button_label" /></Field>
            <div className="md:col-span-2"><Field name="line" title="One line of text (up to 140)" problem={tried ? problems.line : undefined}><input className={input} value={f.line} onChange={(e) => set("line", e.target.value)} maxLength={140} data-testid="ad-field-line" /></Field></div>
            <div className="md:col-span-2"><Field name="link" title="Where the button goes: a path in this site (preferred, such as /employers) or an https:// address" problem={tried ? problems.link : undefined}><input className={input} value={f.link} onChange={(e) => set("link", e.target.value)} data-testid="ad-field-link" /></Field></div>
            <Field name="image_url" title="Small picture (optional): upload one, or paste an address" problem={tried ? problems.image_url : undefined}>
              <input className={input} value={f.image_url} onChange={(e) => set("image_url", e.target.value)} placeholder="https://… or /…" data-testid="ad-field-image_url" />
              <input type="file" accept={ACCEPT} onChange={(e) => void upload(e.target.files?.[0])} className="mt-1 text-sm" data-testid="ad-upload" />
            </Field>
            <Field name="image_alt" title="What the picture shows (needed with a picture)" problem={tried ? problems.image_alt : undefined}><input className={input} value={f.image_alt} onChange={(e) => set("image_alt", e.target.value)} maxLength={140} data-testid="ad-field-image_alt" /></Field>
            <Field name="audience" title="For"><select className={input} value={f.audience} onChange={(e) => set("audience", e.target.value as AdForm["audience"])} data-testid="ad-field-audience"><option value="both">Candidates and employers</option><option value="candidate">Candidates</option><option value="employer">Employers</option></select></Field>
            <Field name="format" title="Format"><select className={input} value={f.format} onChange={(e) => set("format", e.target.value as AdForm["format"])} data-testid="ad-field-format"><option value="inline">Inline in the page</option><option value="popup">Pop-up</option><option value="both">Inline and pop-up</option></select></Field>
            <Field name="priority" title="Priority (0 to 100, higher shows more)" problem={tried ? problems.priority : undefined}><input className={input} inputMode="numeric" value={f.priority} onChange={(e) => set("priority", e.target.value)} data-testid="ad-field-priority" /></Field>
            <Field name="status" title="Status"><select className={input} value={f.status} onChange={(e) => set("status", e.target.value as AdForm["status"])} data-testid="ad-field-status"><option value="draft">Draft (not shown)</option><option value="active">Active</option><option value="paused">Paused (not shown)</option></select></Field>
            <Field name="starts_at" title="Starts (optional)" problem={tried ? problems.starts_at : undefined}><input type="datetime-local" className={input} value={f.starts_at} onChange={(e) => set("starts_at", e.target.value)} data-testid="ad-field-starts_at" /></Field>
            <Field name="ends_at" title="Ends (optional)" problem={tried ? problems.ends_at : undefined}><input type="datetime-local" className={input} value={f.ends_at} onChange={(e) => set("ends_at", e.target.value)} data-testid="ad-field-ends_at" /></Field>
            <Field name="max_impressions" title="Stop after this many views (optional)" problem={tried ? problems.max_impressions : undefined}><input className={input} inputMode="numeric" value={f.max_impressions} onChange={(e) => set("max_impressions", e.target.value)} data-testid="ad-field-max_impressions" /></Field>
            <Field name="max_clicks" title="Stop counting after this many clicks (optional)" problem={tried ? problems.max_clicks : undefined}><input className={input} inputMode="numeric" value={f.max_clicks} onChange={(e) => set("max_clicks", e.target.value)} data-testid="ad-field-max_clicks" /></Field>
          </div>
          <fieldset className="space-y-2"><legend className={label}>Topics it suits (none ticked: every page)</legend>
            <div className="flex flex-wrap gap-3 text-sm">{TOPICS.map((t) => <label key={t} className="flex items-center gap-1.5"><input type="checkbox" checked={f.topics.includes(t)} onChange={() => toggle("topics", t)} data-testid={`ad-topic-${t}`} />{TOPIC_LABEL[t]}</label>)}</div></fieldset>
          <fieldset className="space-y-2"><legend className={label}>Where it may show (none ticked: everywhere)</legend>
            <div className="flex flex-wrap gap-3 text-sm">{PLACEMENTS.map((p) => <label key={p} className="flex items-center gap-1.5"><input type="checkbox" checked={f.placements.includes(p)} onChange={() => toggle("placements", p)} data-testid={`ad-place-${p}`} />{p === "popup" ? "pop-up" : p}</label>)}</div>
            <p className="text-xs text-muted-foreground">Inline places: {SLOTS.length}, one at the foot of each public page. The pop-up needs the format to include it.</p></fieldset>

          <div className="space-y-3" data-testid="ad-preview">
            <h3 className="font-serif text-lg">Preview, exactly as it is shown</h3>
            <div className="space-y-1"><div className={label}>Inline (the reserved space)</div><div className="t3a-ad-slot max-w-3xl" data-testid="ad-preview-inline"><AdCard ad={f} variant="inline" testId="ad-preview-inline-card" /></div></div>
            <div className="space-y-1"><div className={label}>Pop-up (lower left of the page)</div><div className="max-w-[360px]" data-testid="ad-preview-popup"><AdCard ad={f} variant="popup" testId="ad-preview-popup-card" onClose={() => {}} /></div></div>
          </div>

          {tried && Object.keys(problems).length > 0 && <p className="text-sm text-red-700" role="alert">Fix the marked fields first.</p>}
          <div className="flex gap-3">
            <button type="button" disabled={busy} onClick={() => void save()} className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40" data-testid="ad-save">Save</button>
            <button type="button" disabled={busy} onClick={() => { setForm(null); setTried(false); }} className="rounded border border-foreground/40 px-4 py-2 text-sm" data-testid="ad-cancel">Cancel</button>
          </div>
        </section>
      )}

      <section aria-labelledby="ads-list" className="space-y-3">
        <div className="flex items-center gap-3"><h2 id="ads-list" className="font-serif text-xl">All ads ({rows.length})</h2><button type="button" onClick={() => void load()} className="text-sm underline" data-testid="ads-refresh">Refresh counts</button></div>
        {!loaded ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? <p className="text-sm text-muted-foreground">No ads yet.</p> : (
          <ul className="divide-y rounded border">
            {rows.map((r) => {
              const t = totals.get(r.ad_id) ?? { views: 0, clicks: 0 }; const st = standing(r, t.views, now);
              return (
                <li key={r.ad_id} className="space-y-2 p-3 text-sm" data-testid="ad-row" data-ad-id={r.ad_id} data-headline={r.headline}>
                  <div className="flex flex-wrap items-center gap-3">
                    <strong className="min-w-0 flex-1 basis-56">{r.headline}</strong>
                    <span className="rounded bg-muted px-2 py-0.5" data-testid="ad-standing">{st}</span>
                    <span className="rounded bg-muted px-2 py-0.5">{r.audience === "both" ? "candidates and employers" : r.audience === "candidate" ? "candidates" : "employers"}</span>
                    <span className="rounded bg-muted px-2 py-0.5">{r.format}</span>
                    <span data-testid="ad-views">{t.views} views</span><span data-testid="ad-clicks">{t.clicks} clicks</span><span data-testid="ad-ctr">{percent(ctrOf(t.views, t.clicks))}</span>
                  </div>
                  <div className="flex flex-wrap gap-4">
                    <button type="button" className="underline" onClick={() => { setForm(fromRow(r)); setTried(false); window.scrollTo({ top: 0 }); }} data-testid="ad-edit">Edit</button>
                    {r.status === "active" ? <button type="button" disabled={busy} className="underline" onClick={() => void setStatus(r.ad_id, "paused")} data-testid="ad-pause">Pause</button>
                      : <button type="button" disabled={busy} className="underline" onClick={() => void setStatus(r.ad_id, "active")} data-testid="ad-activate">Make active</button>}
                    <button type="button" className="underline" onClick={() => void showStats(r.ad_id)} data-testid="ad-stats">{detail?.id === r.ad_id ? "Hide detail" : "Detail by place and day"}</button>
                    {confirming === r.ad_id
                      ? <span className="flex gap-3"><span>Delete this ad and its counts?</span><button type="button" disabled={busy} className="font-semibold text-red-700 underline" onClick={() => void remove(r.ad_id)} data-testid="ad-delete-confirm">Yes, delete</button><button type="button" className="underline" onClick={() => setConfirming(null)}>No</button></span>
                      : <button type="button" className="underline" onClick={() => setConfirming(r.ad_id)} data-testid="ad-delete">Delete</button>}
                  </div>
                  {detail?.id === r.ad_id && <Detail rows={detail.rows} />}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function Detail({ rows }: { rows: CountRow[] }) {
  const t = totalsByAd(rows).values().next().value;
  if (!t) return <p className="text-muted-foreground" data-testid="ad-detail">No views or clicks yet.</p>;
  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="ad-detail">
      <table className="w-full text-left text-xs"><caption className="text-left font-medium">By place</caption><thead><tr><th>Place</th><th>Views</th><th>Clicks</th><th>Rate</th></tr></thead>
        <tbody>{Object.entries(t.byPlacement).map(([p, v]) => <tr key={p}><td>{p}</td><td>{v.views}</td><td>{v.clicks}</td><td>{percent(ctrOf(v.views, v.clicks))}</td></tr>)}</tbody></table>
      <table className="w-full text-left text-xs"><caption className="text-left font-medium">By day (latest first)</caption><thead><tr><th>Day</th><th>Views</th><th>Clicks</th><th>Rate</th></tr></thead>
        <tbody>{Object.entries(t.byDay).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 14).map(([d, v]) => <tr key={d}><td>{d}</td><td>{v.views}</td><td>{v.clicks}</td><td>{percent(ctrOf(v.views, v.clicks))}</td></tr>)}</tbody></table>
    </div>
  );
}

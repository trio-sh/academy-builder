import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { explain } from "@/lib/meeting/logic";
import { DEFAULT_OUTLINE, MAX_GUIDANCE, MAX_SECTIONS, MAX_TITLE, SCOPES, moveRow, outlineFromDb, outlinePayload, outlineProblems, type OutlineScope, type OutlineSection } from "@/lib/meeting/outline";

const db = supabase as unknown as { rpc: (f: string, a?: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
const input = "w-full rounded border border-foreground/30 bg-background px-2 py-1.5 text-sm";

/** Administrators choose the headings the AI uses when it writes the minutes of a meeting. */
export default function MinutesOutline() {
  const [scope, setScope] = useState<OutlineScope>("default");
  const [rows, setRows] = useState<OutlineSection[]>(DEFAULT_OUTLINE.map((x) => ({ ...x })));
  const [custom, setCustom] = useState(false); const [loaded, setLoaded] = useState(false); const [busy, setBusy] = useState(false); const [dirty, setDirty] = useState(false);
  const load = useCallback(async (s: OutlineScope) => {
    setLoaded(false); const { data, error } = await db.rpc("minutes_template_get", { p_scope: s });
    if (error) { toast.error(explain(error.message)); return setLoaded(true); }
    const o = outlineFromDb(data); setRows(o.rows); setCustom(o.custom); setDirty(false); setLoaded(true);
  }, []);
  useEffect(() => { void load(scope); }, [scope, load]);
  const problems = outlineProblems(rows);
  const edit = (i: number, patch: Partial<OutlineSection>) => { setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x))); setDirty(true); };
  const save = async () => {
    if (problems.overall || Object.keys(problems.rows).length) return;
    setBusy(true); const { error } = await db.rpc("minutes_template_save", { p_scope: scope, p_sections: outlinePayload(rows) }); setBusy(false);
    if (error) return void toast.error(explain(error.message));
    toast.success("Outline saved. It is used for the next meeting that ends."); setCustom(true); setDirty(false);
  };
  const reset = async () => {
    if (!window.confirm("Go back to the standard outline for this kind of meeting?")) return;
    setBusy(true); const { error } = await db.rpc("minutes_template_reset", { p_scope: scope }); setBusy(false);
    if (error) return void toast.error(explain(error.message)); toast.success("Standard outline restored."); await load(scope);
  };
  const help = SCOPES.find((s) => s.value === scope)!.help;
  return (
    <div className="space-y-4" data-testid="minutes-outline">
      <div><h1 className="font-serif text-2xl">Minutes outline</h1><p className="text-sm text-foreground/70">Choose the headings the AI writes the minutes under. The list of who was in attendance and any polls are always added for you.</p></div>
      <label className="block text-sm"><span className="mb-1 block font-medium">Which meetings</span>
        <select data-testid="mo-scope" value={scope} onChange={(e) => setScope(e.target.value as OutlineScope)} className={input}>{SCOPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
      <p className="text-xs text-foreground/70">{help} {scope !== "default" && !custom && loaded ? "This kind has no outline of its own yet, so it uses the one for all meetings (or the standard one)." : ""} {custom ? "A custom outline is saved." : "Showing the standard outline."}</p>
      {problems.overall && <p role="alert" data-testid="mo-overall" className="text-sm text-red-700">{problems.overall}</p>}
      <ol className="space-y-3" data-testid="mo-rows">
        {rows.map((r, i) => (
          <li key={i} className="space-y-2 rounded border p-3" data-testid="mo-row">
            <div className="flex items-center gap-2">
              <span className="w-6 text-sm text-foreground/60">{i + 1}.</span>
              <input data-testid={`mo-title-${i}`} aria-label={`Heading ${i + 1}`} maxLength={MAX_TITLE + 20} value={r.title} onChange={(e) => edit(i, { title: e.target.value })} className={input} placeholder="Heading" />
              <button type="button" aria-label={`Move heading ${i + 1} up`} disabled={i === 0} onClick={() => { setRows(moveRow(rows, i, i - 1)); setDirty(true); }} className="rounded border px-2 py-1 text-xs disabled:opacity-40">↑</button>
              <button type="button" aria-label={`Move heading ${i + 1} down`} disabled={i === rows.length - 1} onClick={() => { setRows(moveRow(rows, i, i + 1)); setDirty(true); }} className="rounded border px-2 py-1 text-xs disabled:opacity-40">↓</button>
              <button type="button" data-testid={`mo-remove-${i}`} aria-label={`Remove heading ${i + 1}`} onClick={() => { setRows(rows.filter((_, j) => j !== i)); setDirty(true); }} className="rounded border px-2 py-1 text-xs text-red-700">Remove</button>
            </div>
            <textarea data-testid={`mo-guidance-${i}`} aria-label={`What to write under heading ${i + 1}`} rows={2} maxLength={MAX_GUIDANCE + 40} value={r.guidance} onChange={(e) => edit(i, { guidance: e.target.value })} className={input} placeholder="What the AI should write under this heading (optional)" />
            {problems.rows[i] && <p role="alert" data-testid={`mo-problem-${i}`} className="text-xs text-red-700">{problems.rows[i]}</p>}
          </li>))}
      </ol>
      <div className="flex flex-wrap gap-3">
        <button type="button" data-testid="mo-add" disabled={rows.length >= MAX_SECTIONS} onClick={() => { setRows([...rows, { title: "", guidance: "" }]); setDirty(true); }} className="rounded border px-3 py-1.5 text-sm disabled:opacity-40">Add a heading</button>
        <button type="button" data-testid="mo-save" disabled={busy || !loaded || !dirty || !!problems.overall || Object.keys(problems.rows).length > 0} onClick={() => void save()} className="rounded bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground disabled:opacity-50">Save the outline</button>
        <button type="button" data-testid="mo-reset" disabled={busy || !custom} onClick={() => void reset()} className="rounded border px-3 py-1.5 text-sm disabled:opacity-40">Back to the standard outline</button>
      </div>
    </div>
  );
}

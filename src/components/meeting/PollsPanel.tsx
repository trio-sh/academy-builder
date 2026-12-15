import { useEffect, useState } from "react";
import { BarChart3, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { MeetingKind } from "@/lib/meeting/logic";
import { MAX_OPTION, MAX_OPTIONS, MAX_QUESTION, MIN_OPTIONS, PRIVACY_NOTE, checkDraft, defaultAnonymous, explainPoll, leaders, percentages, type Poll } from "@/lib/meeting/polls";
import type { PollsState, Voter } from "./usePolls";

type Tone = "dark" | "light";
const cls = (tone: Tone) => ({
  btn: tone === "dark" ? "rounded bg-slate-700 px-2 py-1 text-xs hover:bg-slate-600 disabled:opacity-50" : "rounded border px-2 py-1 text-xs hover:bg-slate-100 disabled:opacity-50",
  primary: "rounded bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50",
  sub: tone === "dark" ? "text-slate-400" : "text-slate-500",
  card: tone === "dark" ? "border-white/10 bg-slate-800" : "border-slate-200 bg-white",
  track: tone === "dark" ? "bg-slate-700" : "bg-slate-200",
  input: tone === "dark" ? "w-full rounded border border-white/20 bg-slate-950 px-2 py-1 text-sm text-white" : "w-full rounded border px-2 py-1 text-sm",
});

/** the counts of a poll as bars with the numbers in words, so they read without the colour */
function Results({ poll, tone, mineChoices }: { poll: Poll; tone: Tone; mineChoices?: number[] }) {
  const c = cls(tone); const pct = percentages(poll.counts, poll.voters, poll.multiple); const top = poll.status === "closed" ? leaders(poll.counts) : [];
  return (
    <ul className="space-y-1.5" data-testid="poll-results">
      {poll.options.map((o, i) => (
        <li key={i} data-testid={`poll-result-${i + 1}`} data-count={poll.counts[i]}>
          <div className="flex items-baseline justify-between gap-2"><span className={top.includes(i + 1) ? "font-semibold" : ""}>{o}{mineChoices?.includes(i + 1) && <span className={`ml-1 text-xs ${c.sub}`}>(your vote)</span>}</span>
            <span className="shrink-0 text-xs tabular-nums" data-testid={`poll-figure-${i + 1}`}>{poll.counts[i]} {poll.counts[i] === 1 ? "vote" : "votes"}, {pct[i]}%</span></div>
          <div className={`mt-0.5 h-2 w-full overflow-hidden rounded ${c.track}`} aria-hidden="true"><div className="h-2 rounded bg-indigo-400 transition-all" style={{ width: `${pct[i]}%` }} /></div>
        </li>))}
    </ul>
  );
}

function PollCard({ poll, mine, canVote, isHost, state, tone }: { poll: Poll; mine: number[] | undefined; canVote: boolean; isHost: boolean; state: PollsState; tone: Tone }) {
  const c = cls(tone); const open = poll.status === "open";
  const [sel, setSel] = useState<number[]>(mine ?? []); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [who, setWho] = useState<Voter[] | null>(null);
  useEffect(() => { if (mine) setSel(mine); }, [mine]);
  const same = (a: number[], b: number[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  const voting = open && canVote;
  const toggle = (n: number) => setSel((cur) => (poll.multiple ? (cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n]) : [n]));
  const submit = async () => { setBusy(true); setErr(null); const e = await state.vote(poll.poll_id, sel); setBusy(false); if (e) setErr(explainPoll(e)); };
  const close = async () => { if (!window.confirm("Close this poll? The results become final.")) return; const e = await state.close(poll.poll_id); if (e) toast.error(explainPoll(e)); };
  const showWho = async () => { if (who) return setWho(null); const r = await state.voters(poll.poll_id); if (r.error) toast.error(explainPoll(r.error)); else setWho(r.rows); };
  const voted = mine && mine.length > 0;
  return (
    <section data-testid="poll-card" data-poll-id={poll.poll_id} data-status={poll.status} aria-labelledby={`poll-q-${poll.poll_id}`} className={`space-y-2 rounded border p-3 text-sm ${c.card}`}>
      <div className="flex items-start justify-between gap-2">
        <h3 id={`poll-q-${poll.poll_id}`} className="font-semibold" data-testid="poll-question-text">{poll.question}</h3>
        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${open ? "bg-emerald-500/20 text-emerald-300" : "bg-slate-500/20 " + c.sub}`} data-testid="poll-status">{open ? "Open" : "Closed"}</span>
      </div>
      {voting ? (
        <fieldset className="space-y-1.5">
          <legend className={`mb-1 text-xs ${c.sub}`}>{poll.multiple ? "Choose one or more. You can change your vote until the host closes the poll." : "Choose one. You can change your vote until the host closes the poll."}</legend>
          {poll.options.map((o, i) => (
            <label key={i} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-white/5">
              <input data-testid={`poll-choice-${i + 1}`} type={poll.multiple ? "checkbox" : "radio"} name={`poll-${poll.poll_id}`} checked={sel.includes(i + 1)} onChange={() => toggle(i + 1)} className="h-4 w-4" />
              <span>{o}</span>
            </label>))}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button data-testid="poll-submit" className={c.primary} disabled={busy || sel.length === 0 || (!!mine && same(sel, mine))} onClick={submit}>{voted ? "Change my vote" : "Vote"}</button>
            {voted && <span className={`text-xs ${c.sub}`} data-testid="poll-voted">You voted.</span>}
          </div>
          {err && <p role="alert" className="text-xs text-amber-300" data-testid="poll-vote-error">{err}</p>}
        </fieldset>
      ) : null}
      <div className={voting ? "border-t border-white/10 pt-2" : ""}>
        {voting && <h4 className={`mb-1 text-xs uppercase tracking-wide ${c.sub}`}>Results so far</h4>}
        <Results poll={poll} tone={tone} mineChoices={voting ? undefined : mine} />
      </div>
      <p className={`text-xs ${c.sub}`} data-testid="poll-summary">{poll.voters} {poll.voters === 1 ? "person has" : "people have"} voted{poll.multiple ? " (several choices allowed, so the shares can add up to more than 100%)" : ""}. {PRIVACY_NOTE(poll.anonymous)}</p>
      {isHost && (
        <div className="flex flex-wrap gap-2">
          {open && <button data-testid="poll-close" className={c.btn} onClick={close}>Close the poll</button>}
          {!poll.anonymous && <button data-testid="poll-voters-btn" className={c.btn} aria-expanded={!!who} onClick={showWho}>{who ? "Hide who voted" : "Who voted"}</button>}
        </div>)}
      {who && (
        <ul className="space-y-0.5 text-xs" data-testid="poll-voters">
          {who.length === 0 && <li className={c.sub}>Nobody has voted yet.</li>}
          {who.map((v) => <li key={v.voter_id} data-testid="poll-voter"><strong>{v.display_name}</strong>: {v.choices.map((n) => poll.options[n - 1]).join(", ")}</li>)}
        </ul>)}
    </section>
  );
}

function StartForm({ kind, state, onDone }: { kind: MeetingKind; state: PollsState; onDone: () => void }) {
  const [q, setQ] = useState(""); const [opts, setOpts] = useState(["", ""]); const [multiple, setMultiple] = useState(false); const [anon, setAnon] = useState(defaultAnonymous(kind));
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const launch = async (e: React.FormEvent) => {
    e.preventDefault(); const d = checkDraft({ question: q, options: opts }); if (d.ok === false) return setErr(d.error);
    setBusy(true); setErr(null); const m = await state.start(d.question, d.options, multiple, anon); setBusy(false);
    if (m) setErr(explainPoll(m)); else onDone();
  };
  const field = "w-full rounded border border-white/20 bg-slate-950 px-2 py-1 text-sm text-white";
  return (
    <form onSubmit={launch} className="space-y-2 rounded border border-white/10 bg-slate-800 p-3 text-sm" data-testid="poll-form" aria-label="Start a poll">
      <label className="block"><span className="mb-0.5 block text-xs text-slate-300">Question</span>
        <input data-testid="poll-question" className={field} value={q} maxLength={MAX_QUESTION} onChange={(e) => setQ(e.target.value)} placeholder="What do you want to ask?" /></label>
      <fieldset className="space-y-1"><legend className="mb-0.5 text-xs text-slate-300">Options ({MIN_OPTIONS} to {MAX_OPTIONS})</legend>
        {opts.map((o, i) => (
          <div key={i} className="flex items-center gap-1">
            <input data-testid={`poll-option-${i + 1}`} aria-label={`Option ${i + 1}`} className={field} value={o} maxLength={MAX_OPTION} onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} />
            {opts.length > MIN_OPTIONS && <button type="button" aria-label={`Remove option ${i + 1}`} className="rounded p-1 text-slate-300 hover:bg-white/10" onClick={() => setOpts(opts.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>}
          </div>))}
        {opts.length < MAX_OPTIONS && <button type="button" data-testid="poll-add-option" className="flex items-center gap-1 text-xs text-slate-300 underline" onClick={() => setOpts([...opts, ""])}><Plus className="h-3 w-3" />Add an option</button>}
      </fieldset>
      <label className="flex items-center gap-2"><input data-testid="poll-multiple" type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} className="h-4 w-4" />Let people choose several options</label>
      <label className="flex items-start gap-2"><input data-testid="poll-anonymous" type="checkbox" checked={anon} onChange={(e) => setAnon(e.target.checked)} className="mt-0.5 h-4 w-4" /><span>Anonymous<span className="block text-xs text-slate-400">{anon ? "Nobody, you included, will be able to see who voted for what." : "You will be able to see who voted for what. Everyone else sees only the counts."}</span></span></label>
      {err && <p role="alert" className="text-xs text-amber-300" data-testid="poll-error">{err}</p>}
      <div className="flex gap-2"><button type="submit" data-testid="poll-launch" disabled={busy} className={cls("dark").primary}>Start the poll</button><button type="button" className={cls("dark").btn} onClick={onDone}>Cancel</button></div>
    </form>
  );
}

/** the polls of a meeting: the open one with its live counts, and the closed ones with their final counts. The host starts and closes them; the people let in vote. After the meeting it is read only. */
export function PollsPanel({ state, isHost, kind, canVote, meetingOpen, tone = "dark" }: { state: PollsState; isHost: boolean; kind: MeetingKind; canVote: boolean; meetingOpen: boolean; tone?: Tone }) {
  const c = cls(tone); const [starting, setStarting] = useState(false);
  const openPoll = state.polls.find((p) => p.status === "open"); const closed = state.polls.filter((p) => p.status === "closed");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-sm" data-testid="polls-panel" role="region" aria-label="Polls">
      {isHost && meetingOpen && !openPoll && !starting && <button data-testid="poll-start" className={`${c.primary} flex items-center justify-center gap-1 py-2`} onClick={() => setStarting(true)}><BarChart3 className="h-4 w-4" />Start a poll</button>}
      {isHost && meetingOpen && !openPoll && starting && <StartForm kind={kind} state={state} onDone={() => setStarting(false)} />}
      {openPoll && <PollCard key={openPoll.poll_id} poll={openPoll} mine={state.mine.get(openPoll.poll_id)} canVote={canVote && meetingOpen} isHost={isHost} state={state} tone={tone} />}
      {!openPoll && closed.length === 0 && <p className={c.sub} data-testid="polls-empty">{isHost && meetingOpen ? "No polls yet. Start one to ask everyone a quick question." : "There are no polls in this meeting."}</p>}
      {closed.length > 0 && <h3 className={`text-xs uppercase tracking-wide ${c.sub}`}>Closed polls</h3>}
      {closed.map((p) => <PollCard key={p.poll_id} poll={p} mine={state.mine.get(p.poll_id)} canVote={false} isHost={isHost} state={state} tone={tone} />)}
    </div>
  );
}

/** a thin bar under the header, not a dialog: a poll is open, and a way to get to it. It does not cover the video, nor hold the keyboard. */
export function PollBar({ poll, voted, panelOpen, onOpen }: { poll: Poll | undefined; voted: boolean; panelOpen: boolean; onOpen: () => void }) {
  if (!poll || panelOpen) return <div aria-live="polite" className="sr-only" />;
  return (
    <div role="status" aria-live="polite" data-testid="poll-bar" className="flex flex-wrap items-center gap-2 bg-indigo-500/20 px-4 py-1 text-xs text-indigo-100">
      <BarChart3 className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate"><strong>Poll:</strong> {poll.question}</span>
      <button data-testid="poll-bar-open" className="rounded bg-indigo-600 px-2 py-0.5 font-semibold text-white hover:bg-indigo-500" onClick={onOpen}>{voted ? "See results" : "Vote now"}</button>
    </div>
  );
}

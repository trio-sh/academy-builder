import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useMeetingClient } from "./MeetingClientContext";
import type { BreakoutState } from "./useBreakouts";
import { defaultNames, myRoom, roster, shuffled, splitEvenly, timeLeft } from "@/lib/meeting/breakouts";

interface Person { user_id: string; name: string }
const say = (m: string) => (/BREAKOUT_ROOM_COUNT_INVALID/.test(m) ? "Use between 2 and 10 rooms." : /BREAKOUT_ROOM_NAME_INVALID/.test(m) ? "Give every room a name of up to 40 characters." : /BREAKOUT_MINUTES_INVALID/.test(m) ? "The time limit is between 1 and 120 minutes." : /BREAKOUT_CHOICE_NOT_ALLOWED/.test(m) ? "The host has not let people choose their room." : /BREAKOUT_NOT_OPEN/.test(m) ? "The rooms are not open." : /BREAKOUT_PERSON_NOT_IN_MEETING/.test(m) ? "That person is not in the meeting." : /MEETING_HOST_ONLY/.test(m) ? "Only the host can do that." : "That did not work. Try again.");
const sel = "rounded border bg-white p-1 text-xs text-slate-900";

/** the clock for "4:05 left", ticking each second while there is a limit */
function useNow(active: boolean) { const [now, setNow] = useState(() => Date.now()); useEffect(() => { if (!active) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [active]); return now; }

/** everyone: which room they are in, the time left, and a way back to the main room or to another room if the host allowed it */
export function BreakoutBanner({ meetingId, me, state }: { meetingId: string; me: string; state: BreakoutState }) {
  const { db } = useMeetingClient(); const now = useNow(state.open && state.endsAt !== null);
  if (!state.open) return null;
  const room = myRoom(state.open, state.names, state.assignments, me); const left = timeLeft(state.endsAt, now);
  const choose = async (v: string) => { const { error } = await db.rpc("meeting_breakout_choose", { p_meeting: meetingId, p_room: v === "" ? null : Number(v) }); if (error) toast.error(say(error.message)); };
  return (
    <div data-testid="breakout-banner" data-room={room ?? 0} role="status" className="flex flex-wrap items-center gap-3 bg-violet-900/70 px-4 py-2 text-sm text-white">
      <span><strong>{room === null ? "Main room" : state.names[room - 1]}</strong>{room === null ? " · breakout rooms are open" : " · breakout room"}</span>
      {left && <span data-testid="breakout-timer" className="rounded bg-black/30 px-2 py-0.5 tabular-nums">{left} left</span>}
      {state.allowChoice && (
        <label className="ml-auto flex items-center gap-2">Go to
          <select data-testid="breakout-choose" className={sel} value={room ?? ""} onChange={(e) => void choose(e.target.value)}>
            <option value="">Main room</option>{state.names.map((n, i) => <option key={i} value={i + 1}>{n}</option>)}
          </select></label>)}
    </div>
  );
}

/** the host's panel: open the rooms (how many, names, who goes where or let people choose, a time limit), then see who is where, move people and close the rooms */
export function BreakoutPanel({ meetingId, people, hostId, state, onClose }: { meetingId: string; people: Person[]; hostId: string; state: BreakoutState; onClose: () => void }) {
  const { db } = useMeetingClient(); const now = useNow(state.open && state.endsAt !== null);
  const assignable = people.filter((p) => p.user_id !== hostId);
  const [n, setN] = useState(2); const [names, setNames] = useState(defaultNames(2)); const [mode, setMode] = useState<"random" | "manual">("random");
  const [manual, setManual] = useState<Record<string, number>>({}); const [minutes, setMinutes] = useState(""); const [choice, setChoice] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const setCount = (k: number) => { setN(k); setNames((cur) => Array.from({ length: k }, (_, i) => cur[i] ?? `Room ${i + 1}`)); };
  const run = async (fn: string, args: Record<string, unknown>, ok?: string) => { setBusy(true); setError(null); const { error: e } = await db.rpc(fn, args); setBusy(false); if (e) { setError(say(e.message)); return false; } if (ok) toast.success(ok); return true; };
  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    const assign = mode === "random" ? splitEvenly(shuffled(assignable.map((p) => p.user_id)), n) : Object.fromEntries(Object.entries(manual).filter(([, r]) => r >= 1 && r <= n));
    await run("meeting_breakout_start", { p_meeting: meetingId, p_names: names.map((x) => x.trim() || "Room"), p_assign: choice && mode === "random" ? {} : assign, p_minutes: minutes.trim() === "" ? null : Number(minutes), p_allow_choice: choice }, "Breakout rooms are open");
  };
  const rooms = roster(state.names, state.assignments, people.map((p) => p.user_id)); const nameOf = (id: string) => people.find((p) => p.user_id === id)?.name ?? "Guest";
  return (
    <aside data-testid="breakout-panel" className="absolute right-3 top-14 z-20 max-h-[80vh] w-[22rem] overflow-y-auto rounded-lg border border-slate-600 bg-slate-800 p-3 text-sm text-white shadow-xl">
      <div className="mb-2 flex items-center"><h2 className="font-semibold">Breakout rooms</h2><button data-testid="breakout-close-panel" className="ml-auto text-xs underline" onClick={onClose}>Hide</button></div>
      {error && <p role="alert" data-testid="breakout-error" className="mb-2 text-red-300">{error}</p>}
      {!state.open ? (
        <form onSubmit={start} className="space-y-2">
          <label className="block text-xs">How many rooms<select data-testid="bo-count" className={`${sel} ml-2`} value={n} onChange={(e) => setCount(Number(e.target.value))}>{Array.from({ length: 9 }, (_, i) => i + 2).map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
          <div className="grid grid-cols-2 gap-1">{names.map((nm, i) => <input key={i} data-testid={`bo-name-${i + 1}`} aria-label={`Name of room ${i + 1}`} maxLength={40} value={nm} onChange={(e) => setNames((cur) => cur.map((x, j) => (j === i ? e.target.value : x)))} className="rounded border bg-white p-1 text-xs text-slate-900" />)}</div>
          <fieldset className="space-y-1 text-xs"><legend className="sr-only">Who goes where</legend>
            <label className="flex items-center gap-2"><input type="radio" name="bo-mode" data-testid="bo-mode-random" checked={mode === "random"} onChange={() => setMode("random")} />Split people evenly, at random</label>
            <label className="flex items-center gap-2"><input type="radio" name="bo-mode" data-testid="bo-mode-manual" checked={mode === "manual"} onChange={() => setMode("manual")} />I will choose who goes where</label></fieldset>
          {mode === "manual" && <ul className="space-y-1">{assignable.map((p) => <li key={p.user_id} className="flex items-center gap-2 text-xs"><span className="min-w-0 flex-1 truncate">{p.name}</span>
            <select data-testid={`bo-assign-${p.user_id}`} className={sel} value={manual[p.user_id] ?? 0} onChange={(e) => setManual((cur) => ({ ...cur, [p.user_id]: Number(e.target.value) }))}><option value={0}>Main room</option>{names.map((nm, i) => <option key={i} value={i + 1}>{nm || `Room ${i + 1}`}</option>)}</select></li>)}</ul>}
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid="bo-choice" checked={choice} onChange={(e) => setChoice(e.target.checked)} />Let people choose their own room</label>
          <label className="block text-xs">Time limit in minutes (empty for none)<input data-testid="bo-minutes" inputMode="numeric" className="ml-2 w-16 rounded border bg-white p-1 text-slate-900" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, "").slice(0, 3))} /></label>
          <button data-testid="bo-start" disabled={busy || assignable.length === 0 && !choice} className="w-full rounded bg-violet-600 px-3 py-2 font-semibold disabled:opacity-50">Open the rooms</button>
          {assignable.length === 0 && <p className="text-xs text-slate-300">Nobody else is in the meeting yet.</p>}
        </form>
      ) : (
        <div className="space-y-2">
          {state.endsAt !== null && <p data-testid="bo-time" className="text-xs">Time left <strong className="tabular-nums">{timeLeft(state.endsAt, now)}</strong></p>}
          {rooms.map((members, i) => (
            <section key={i} data-testid={`bo-room-${i}`} className="rounded border border-slate-600 p-2">
              <div className="flex items-center text-xs font-semibold"><span>{i === 0 ? "Main room" : state.names[i - 1]}</span><span className="ml-auto font-normal text-slate-300">{members.length}</span>{i > 0 && <button data-testid={`bo-join-${i}`} className="ml-3 underline" onClick={() => void run("meeting_breakout_move", { p_meeting: meetingId, p_user: hostId, p_room: i })}>Join</button>}</div>
              <ul className="mt-1 space-y-1">{members.map((id) => <li key={id} className="flex items-center gap-2 text-xs"><span className="min-w-0 flex-1 truncate">{nameOf(id)}{id === hostId ? " (you)" : ""}</span>
                <select aria-label={`Move ${nameOf(id)}`} data-testid={`bo-move-${id}`} className={sel} value={i} onChange={(e) => void run("meeting_breakout_move", { p_meeting: meetingId, p_user: id, p_room: Number(e.target.value) === 0 ? null : Number(e.target.value) })}><option value={0}>Main room</option>{state.names.map((nm, k) => <option key={k} value={k + 1}>{nm}</option>)}</select></li>)}</ul>
            </section>))}
          <button data-testid="bo-end" disabled={busy} className="w-full rounded bg-red-700 px-3 py-2 font-semibold disabled:opacity-50" onClick={async () => { if (window.confirm("Close all rooms and bring everyone back to the main room?")) await run("meeting_breakout_close", { p_meeting: meetingId }, "Breakout rooms closed"); }}>Close all rooms</button>
        </div>)}
    </aside>
  );
}

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, Trash2, Video } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { KIND_HELP, KIND_LABEL, explain, kindsFor, meetingLink, type MeetingKind } from "@/lib/meeting/logic";
import { useIsBoard } from "@/lib/meeting/useIsBoard";
import { sendMeetingEmail } from "@/lib/meeting/email";
import { GUEST_KINDS, REOPEN_WINDOW_MS, parseGuestEmails, type GuestInvite } from "@/lib/meeting/invites";
import { GuestLinkControls } from "@/components/meeting/GuestLinkControls";
import { RECURRENCES, MAX_OCCURRENCES, browserZone, buildIcs, formatWhen, occurrences, reminderState, type Recurrence } from "@/lib/meeting/schedule";

const db = supabase as unknown as { from: (t: string) => any; rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
interface Row { cancelled_at?: string | null; ended_at?: string | null; meeting_id: string; kind: MeetingKind; title: string; host_id: string; status: "open" | "ended"; created_at: string; starts_at: string | null; duration_minutes: number | null; timezone: string | null; series_id: string | null; series_index: number | null; recurrence: string; waiting_room: boolean }
interface Invitable { user_id: string; label: string; role: string }
const DESK: Record<string, string> = { admin: "/dashboard/admin", mentor: "/dashboard/mentor", candidate: "/dashboard/candidate", employer: "/dashboard/employer", school_admin: "/dashboard/school" };

const starts_count = (rec: Recurrence, n: number) => (rec === "none" ? 1 : Math.max(1, Math.min(n, MAX_OCCURRENCES)));
const ZONES: string[] = (() => { try { return (Intl as any).supportedValuesOf("timeZone") as string[]; } catch { return [browserZone()]; } })();

/** downloads a calendar file for one meeting or a whole series */
function downloadIcs(rows: Row[], name: string) {
  const text = buildIcs(rows.filter((r) => r.starts_at).map((r) => ({ uid: r.meeting_id, start: r.starts_at!, durationMin: r.duration_minutes ?? 60, title: r.title, url: meetingLink(window.location.origin, r.meeting_id), organiserTz: r.timezone })));
  const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = `${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "meeting"}.ics`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Meetings() {
  const { user, profile } = useAuth();
  const myId = user?.id ?? "";
  const onBoard = useIsBoard(myId) === true;
  const kinds = kindsFor(profile?.role, onBoard);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [kind, setKind] = useState<MeetingKind | "">("");
  const [title, setTitle] = useState("");
  const [options, setOptions] = useState<Invitable[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [when, setWhen] = useState<"now" | "later">("now");
  const [date, setDate] = useState(""); const [time, setTime] = useState("10:00"); const [duration, setDuration] = useState(60);
  const [tz, setTz] = useState(browserZone()); const [rec, setRec] = useState<Recurrence>("none"); const [count, setCount] = useState(4);
  const [waitingRoom, setWaitingRoom] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [emailIt, setEmailIt] = useState(true);
  const [linkFor, setLinkFor] = useState<string | null>(null);
  const [guestInvites, setGuestInvites] = useState<GuestInvite[]>([]);
  const [lookup, setLookup] = useState(""); const [lookupMsg, setLookupMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await db.from("meetings").select("meeting_id,kind,title,host_id,status,created_at,starts_at,duration_minutes,timezone,series_id,series_index,recurrence,waiting_room,cancelled_at,ended_at").order("created_at", { ascending: false });
    setRows(data ?? []);
  }, []);
  useEffect(() => { if (myId) void load(); }, [myId, load]);
  useEffect(() => { if (!kind && kinds.length === 1) setKind(kinds[0]); }, [kinds.join(), kind]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setChosen(new Set()); setOptions([]); setGuestInvites([]);
    if (!kind || kind === "open") return;
    let live = true;
    db.rpc("meeting_invitable", { p_kind: kind }).then(({ data }) => { if (!live) return; const list = (data ?? []) as Invitable[]; setOptions(list); if (kind === "board") setChosen(new Set(list.slice(0, 11).map((x) => x.user_id))); });      // a board meeting invites the whole board unless the host unticks someone
    return () => { live = false; };
  }, [kind]);

  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else if (n.size < 11 && (kind !== "mentor_candidate" || n.size < 1)) n.add(id); return n; });
  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    if (!kind) return setError("Choose the kind of meeting.");
    const args: Record<string, unknown> = { p_kind: kind, p_title: title, p_invitees: [...chosen], p_waiting_room: waitingRoom };
    setLinkFor(null);
    if (when === "later") {
      if (!date) return setError("Choose the date.");
      const starts = occurrences({ date, time }, tz, rec, count);
      if (starts[0].getTime() < Date.now() - 5 * 60000) return setError("That time has already passed.");
      Object.assign(args, { p_starts: starts.map((d) => d.toISOString()), p_duration: duration, p_timezone: tz, p_recurrence: rec });
    }
    setBusy(true);
    const isOpen = kind === "open";
    const { data, error: err } = isOpen
      ? await db.rpc("meeting_create_open", { p_title: title, p_starts: args.p_starts ?? null, p_duration: args.p_duration ?? 60, p_timezone: args.p_timezone ?? null, p_recurrence: args.p_recurrence ?? "none", p_waiting_room: waitingRoom ?? true })
      : await db.rpc("meeting_create", args);
    setBusy(false);
    if (err) return setError(explain(err.message));
    const invitedGuests = guestInvites; setTitle(""); setChosen(new Set()); setGuestInvites([]); await load();
    if (isOpen && when === "later") setLinkFor(data as string);
    if (invitedGuests.length) { const m = await inviteGuests(data as string, invitedGuests); (m.ok ? toast.success : toast.error)(m.message); }
    if (emailIt && kind !== "open") { setBusy(true); const m = await sendMeetingEmail(data as string); setBusy(false); (m.ok ? toast.success : toast.error)(m.message); }
    if (when === "now") window.location.assign(`/meet/${data}`);
    else toast.success(rec === "none" ? "Meeting scheduled" : `${starts_count(rec, count)} meetings scheduled`);
  };
  const find = async () => {
    setLookupMsg(null);
    if (!kind) return setLookupMsg("Choose the kind of meeting first.");
    const email = lookup.trim(); if (!/^\S+@\S+\.\S+$/.test(email)) return setLookupMsg("Type a full email address.");
    const { data } = await db.rpc("meeting_find_invitee", { p_kind: kind, p_email: email });
    const hit = ((data ?? []) as Invitable[])[0];
    if (!hit) {
      if (!GUEST_KINDS.includes(kind)) return setLookupMsg("A mentor and candidate meeting is between the two of you, so it cannot take guests. They need an account as your mentor or candidate.");
      const { added, rejected } = parseGuestEmails(email, guestInvites);
      if (rejected.length) return setLookupMsg("That is not a valid email address.");
      if (chosen.size + guestInvites.length + added.length > 10) return setLookupMsg("Invite up to ten people at a time.");
      setGuestInvites((g) => [...g, ...added]); setLookup(""); return setLookupMsg(added.length ? `Added ${email.toLowerCase()} as a guest. They need no account: they get a personal link by email.` : "Already added.");
    }
    setOptions((o) => (o.some((x) => x.user_id === hit.user_id) ? o : [...o, hit]));
    setChosen((c) => { const n = new Set(c); if (n.size < 11 && (kind !== "mentor_candidate" || n.size < 1)) n.add(hit.user_id); return n; });
    setLookup(""); setLookupMsg(`Added ${hit.label}.`);
  };
  const inviteGuests = async (meetingId: string, people: GuestInvite[]): Promise<{ ok: boolean; message: string }> => {
    const { error: e } = await db.rpc("meeting_invite_guests", { p_meeting: meetingId, p_people: people.map((p) => ({ email: p.email, name: p.name ?? null })) });
    if (e) return { ok: false, message: explain(e.message) };
    return sendMeetingEmail(meetingId, "meeting_guest_invite");
  };
  const [inviting, setInviting] = useState<Row | null>(null); const [inviteText, setInviteText] = useState(""); const [inviteMsg, setInviteMsg] = useState<string | null>(null); const [inviteBusy, setInviteBusy] = useState(false);
  const sendInvites = async (e: React.FormEvent) => {
    e.preventDefault(); if (!inviting) return; setInviteMsg(null);
    const { added, rejected } = parseGuestEmails(inviteText, []);
    if (rejected.length) return setInviteMsg(`Not a valid email address: ${rejected.join(", ")}`);
    if (!added.length) return setInviteMsg("Type at least one email address.");
    if (added.length > 10) return setInviteMsg("Invite up to ten people at a time.");
    setInviteBusy(true); const m = await inviteGuests(inviting.meeting_id, added); setInviteBusy(false);
    (m.ok ? toast.success : toast.error)(m.message); if (m.ok) { setInviteText(""); setInviting(null); }
  };
  const endMeeting = (r: Row) => { if (window.confirm(`End "${r.title}" for everyone now? People still in the call will be dropped. (You can reopen it for up to a day if it was a mistake.)`)) void act("meeting_end", r.meeting_id, "Meeting ended"); };
  const act = async (fn: string, id: string, ok: string) => { const { error: err } = await db.rpc(fn, { p_meeting: id }); if (err) toast.error(explain(err.message)); else { toast.success(ok); await load(); } };

  const cancel = async (r: Row) => {
    if (!window.confirm(`Cancel "${r.title}"?${r.kind === "open" ? "" : " Everyone invited will be emailed."}`)) return;
    const { error: e } = await db.rpc("meeting_cancel", { p_meeting: r.meeting_id });
    if (e) { if (/MEETING_ALREADY_HELD/.test(e.message)) return act("meeting_end", r.meeting_id, "Meeting ended"); return void toast.error(explain(e.message)); }       // people were already in it: it is ended, not cancelled
    if (r.kind !== "open") { const m = await sendMeetingEmail(r.meeting_id, "meeting_cancelled"); (m.ok ? toast.success : toast.error)(m.message); }
    toast.success("Meeting cancelled"); await load();
  };
  const [moving, setMoving] = useState<Row | null>(null);
  const [mv, setMv] = useState({ date: "", time: "10:00", duration: 60, tz: browserZone(), mail: true }); const [mvError, setMvError] = useState<string | null>(null); const [mvBusy, setMvBusy] = useState(false);
  const startMove = (r: Row) => {
    const tz = r.timezone || browserZone(); const d = new Date(r.starts_at!);
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d); const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
    setMv({ date, time, duration: r.duration_minutes ?? 60, tz, mail: r.kind !== "open" }); setMvError(null); setMoving(r);
  };
  const saveMove = async (e: React.FormEvent) => {
    e.preventDefault(); if (!moving) return; setMvError(null);
    if (!mv.date) return setMvError("Choose the date.");
    const start = occurrences({ date: mv.date, time: mv.time }, mv.tz, "none", 1)[0];
    if (start.getTime() < Date.now() - 5 * 60000) return setMvError("That time has already passed.");
    setMvBusy(true); const { error: err } = await db.rpc("meeting_reschedule", { p_meeting: moving.meeting_id, p_start: start.toISOString(), p_duration: mv.duration, p_timezone: mv.tz }); setMvBusy(false);
    if (err) return setMvError(explain(err.message));
    if (mv.mail && moving.kind !== "open") { const m = await sendMeetingEmail(moving.meeting_id, "meeting_updated"); (m.ok ? toast.success : toast.error)(m.message); }
    toast.success("Time changed"); setMoving(null); await load();
  };

  const viewerTz = browserZone();
  const open = (rows ?? []).filter((r) => r.status === "open").sort((a, b) => (a.starts_at ?? "~").localeCompare(b.starts_at ?? "~") || b.created_at.localeCompare(a.created_at)), ended = (rows ?? []).filter((r) => r.status === "ended");
  const series = (r: Row) => (rows ?? []).filter((x) => x.series_id && x.series_id === r.series_id && x.status === "open").sort((a, b) => (a.series_index ?? 0) - (b.series_index ?? 0));
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900" data-testid="meetings-page">
      <header className="flex items-center gap-4 border-b bg-white px-6 py-3">
        <Video className="h-5 w-5 text-indigo-600" /><h1 className="font-serif text-xl">Meetings</h1>
        {onBoard && <Link data-testid="meetings-forum-link" className="ml-auto text-sm underline" to="/board-forum">Board forum</Link>}
        <Link className={`${onBoard ? "" : "ml-auto "}text-sm underline`} to={DESK[profile?.role ?? ""] ?? "/"}>Back to your desk</Link>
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
              <fieldset className="space-y-2 text-sm"><legend className="mb-1 font-medium">When</legend>
                <label className="mr-4 inline-flex items-center gap-2"><input type="radio" name="when" data-testid="mt-now" checked={when === "now"} onChange={() => setWhen("now")} />Start now</label>
                <label className="inline-flex items-center gap-2"><input type="radio" name="when" data-testid="mt-later" checked={when === "later"} onChange={() => setWhen("later")} />Schedule for later</label>
                {when === "later" && (
                  <div className="grid gap-2 sm:grid-cols-2" data-testid="mt-schedule">
                    <label>Date<input type="date" data-testid="mt-date" value={date} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} className="mt-1 w-full rounded border p-2" /></label>
                    <label>Time<input type="time" data-testid="mt-time" value={time} onChange={(e) => setTime(e.target.value)} className="mt-1 w-full rounded border p-2" /></label>
                    <label>Length<select data-testid="mt-duration" value={duration} onChange={(e) => setDuration(Number(e.target.value))} className="mt-1 w-full rounded border p-2">{[15, 30, 45, 60, 90, 120, 180].map((m) => <option key={m} value={m}>{m} minutes</option>)}</select></label>
                    <label>Time zone<select data-testid="mt-tz" value={tz} onChange={(e) => setTz(e.target.value)} className="mt-1 w-full rounded border p-2">{[...new Set([browserZone(), ...ZONES])].map((z) => <option key={z} value={z}>{z}</option>)}</select></label>
                    <label>Repeats<select data-testid="mt-rec" value={rec} onChange={(e) => setRec(e.target.value as Recurrence)} className="mt-1 w-full rounded border p-2">{RECURRENCES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></label>
                    {rec !== "none" && <label>How many meetings<input type="number" data-testid="mt-count" min={2} max={MAX_OCCURRENCES} value={count} onChange={(e) => setCount(Number(e.target.value))} className="mt-1 w-full rounded border p-2" /></label>}
                    <p className="text-xs text-slate-600 sm:col-span-2">Times are in {tz}. Everyone sees the time in their own zone. Guests can come in from 15 minutes before the start.</p>
                  </div>)}
              </fieldset>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid="mt-waiting" checked={waitingRoom ?? (kind === "admin_employer" || kind === "open")} onChange={(e) => setWaitingRoom(e.target.checked)} />Use a waiting room (you admit each person)</label>
              {kind && <fieldset className="text-sm"><legend className="mb-1 font-medium">{kind === "open" ? "Invite people by email (optional)" : <>Who to meet {kind === "mentor_candidate" ? "(one person)" : "(up to eleven)"}</>}</legend>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <input type="email" data-testid="mt-lookup" aria-label="Invite by email address" placeholder={kind === "mentor_candidate" ? "Invite by email address" : "Invite anyone by email address"} value={lookup} onChange={(e) => setLookup(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void find(); } }} className="min-w-0 flex-1 rounded border p-2" />
                  <button type="button" data-testid="mt-lookup-add" onClick={() => void find()} className="rounded border px-3 py-2 text-xs font-semibold">Add</button>
                </div>
                {lookupMsg && <p data-testid="mt-lookup-msg" role="status" className="mb-2 text-xs text-slate-700">{lookupMsg}</p>}
                {guestInvites.length > 0 && <ul className="mb-2 flex flex-wrap gap-2" data-testid="mt-guest-invites">{guestInvites.map((g) => <li key={g.email} className="flex items-center gap-1 rounded bg-indigo-50 px-2 py-1 text-xs">{g.email}<span className="text-slate-500">guest</span><button type="button" aria-label={`Remove ${g.email}`} className="ml-1 font-bold" onClick={() => setGuestInvites((l) => l.filter((x) => x.email !== g.email))}>×</button></li>)}</ul>}
                {kind && kind !== "open" && options.length === 0 && <p className="text-slate-600">No one is available for this kind of meeting yet.</p>}
                <ul className={`max-h-48 space-y-1 overflow-y-auto ${kind === "open" ? "hidden" : ""}`} data-testid="mt-people">
                  {options.map((o) => <li key={o.user_id}><label className="flex items-center gap-2"><input type="checkbox" data-testid={`mt-person-${o.user_id}`} checked={chosen.has(o.user_id)} onChange={() => toggle(o.user_id)} />{o.label}<span className="text-xs text-slate-500">{o.role}</span></label></li>)}
                </ul>{kind === "board" && options.length > 0 && <p data-testid="mt-board-note" className="mt-1 text-xs text-slate-600">The whole board is invited and emailed unless you untick someone{options.length > 11 ? ". A meeting holds you and up to eleven others, so the first eleven are ticked." : "."}</p>}</fieldset>}
              {kind && <p data-testid="mt-transcript-note" className="text-xs text-slate-600">{kind === "open" ? "Captions and a transcript start off. You can turn them on in the call; everyone then sees a notice." : kind === "mentor_candidate" ? "Captions and a transcript are off for this kind of meeting unless both of you agree during the call." : kind === "board" ? "Captions and a transcript start on, and everyone sees a notice. When the meeting ends, notes are made by AI, posted to the Board forum and emailed to everyone who was in it. You can turn it off in the call." : "Captions and a transcript start on, and everyone sees a notice (each person can say no to their own words). When the meeting ends, notes are made by AI and emailed to everyone who was in it. You can turn it off in the call."}</p>}
              {kind !== "open" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid="mt-email" checked={emailIt} onChange={(e) => setEmailIt(e.target.checked)} />Email the invitation (with a calendar file) to the people I invite</label>}
              {error && <p role="alert" data-testid="mt-error" className="text-sm text-red-700">{error}</p>}
              <button data-testid="mt-create" disabled={busy || !kind} className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{when === "now" ? "Create and open" : "Schedule"}</button>
            </form>
          </section>)}

        {linkFor && <section className="rounded-lg border bg-white p-4 text-slate-900" data-testid="meetings-link-panel"><GuestLinkControls meetingId={linkFor} tone="light" /></section>}

        {inviting && (
          <section className="rounded-lg border bg-white p-4" data-testid="mt-invite-panel">
            <h2 className="mb-1 font-semibold">Invite people to "{inviting.title}" by email</h2>
            <p className="mb-2 text-xs text-slate-600">Anyone, with or without an account. Each person gets their own link by email and comes straight in. Separate addresses with commas or new lines.</p>
            <form onSubmit={sendInvites} className="space-y-2 text-sm">
              <textarea data-testid="mt-invite-emails" aria-label="Email addresses to invite" rows={3} value={inviteText} onChange={(e) => setInviteText(e.target.value)} className="w-full rounded border p-2" />
              {inviteMsg && <p role="alert" data-testid="mt-invite-msg" className="text-red-700">{inviteMsg}</p>}
              <div className="flex gap-3"><button data-testid="mt-invite-send" disabled={inviteBusy} className="rounded bg-indigo-600 px-4 py-2 font-semibold text-white disabled:opacity-50">Send the invitations</button><button type="button" className="underline" onClick={() => setInviting(null)}>Close</button></div>
            </form>
          </section>)}

        {moving && (
          <section className="rounded-lg border bg-white p-4" data-testid="mt-move-panel">
            <h2 className="mb-2 font-semibold">Change the time of "{moving.title}"</h2>
            <form onSubmit={saveMove} className="grid max-w-xl grid-cols-2 gap-2 text-sm">
              <label>Date<input data-testid="mv-date" type="date" className="w-full rounded border p-2" value={mv.date} onChange={(e) => setMv({ ...mv, date: e.target.value })} /></label>
              <label>Time<input data-testid="mv-time" type="time" className="w-full rounded border p-2" value={mv.time} onChange={(e) => setMv({ ...mv, time: e.target.value })} /></label>
              <label>Length (minutes)<input type="number" min={5} max={480} className="w-full rounded border p-2" value={mv.duration} onChange={(e) => setMv({ ...mv, duration: Number(e.target.value) || 60 })} /></label>
              <label>Time zone<input className="w-full rounded border p-2" value={mv.tz} onChange={(e) => setMv({ ...mv, tz: e.target.value })} /></label>
              {moving.kind !== "open" && <label className="col-span-2 flex items-center gap-2"><input type="checkbox" checked={mv.mail} onChange={(e) => setMv({ ...mv, mail: e.target.checked })} />Email everyone invited the new time</label>}
              {mvError && <p role="alert" data-testid="mv-error" className="col-span-2 text-red-700">{mvError}</p>}
              <div className="col-span-2 flex gap-3"><button data-testid="mv-save" disabled={mvBusy} className="rounded bg-indigo-600 px-4 py-2 font-semibold text-white disabled:opacity-50">Save the new time</button><button type="button" className="underline" onClick={() => setMoving(null)}>Close</button></div>
            </form>
          </section>)}

        <List title="Open and upcoming meetings" rows={open} myId={myId} viewerTz={viewerTz} empty="No open meetings.">
          {(r) => <><Link data-testid={`mt-open-${r.meeting_id}`} to={`/meet/${r.meeting_id}`} className="rounded bg-indigo-600 px-3 py-1 text-xs font-semibold text-white">Join</Link>
            <button className="text-xs underline" onClick={() => { void navigator.clipboard?.writeText(meetingLink(window.location.origin, r.meeting_id)); toast("Link copied"); }}><Copy className="mr-1 inline h-3 w-3" />Copy link</button>
            {r.starts_at && <button data-testid={`mt-ics-${r.meeting_id}`} className="text-xs underline" onClick={() => downloadIcs([r], r.title)}>Add to calendar</button>}
            {r.series_id && series(r).length > 1 && <button data-testid={`mt-ics-series-${r.meeting_id}`} className="text-xs underline" onClick={() => downloadIcs(series(r), r.title)}>Whole series</button>}
            {r.host_id === myId && r.kind === "open" && <button data-testid={`mt-link-${r.meeting_id}`} className="text-xs underline" onClick={() => setLinkFor(linkFor === r.meeting_id ? null : r.meeting_id)}>Guest link</button>}
            {r.host_id === myId && GUEST_KINDS.includes(r.kind) && <button data-testid={`mt-invite-${r.meeting_id}`} className="text-xs underline" onClick={() => { setInviting(inviting?.meeting_id === r.meeting_id ? null : r); setInviteMsg(null); }}>Invite by email</button>}
            {r.host_id === myId && r.kind !== "open" && <button data-testid={`mt-mail-${r.meeting_id}`} className="text-xs underline" onClick={async () => { const m = await sendMeetingEmail(r.meeting_id, "meeting_reminder"); (m.ok ? toast.success : toast.error)(m.message); }}>Email a reminder</button>}
            {r.host_id === myId && r.starts_at && <button data-testid={`mt-move-${r.meeting_id}`} className="text-xs underline" onClick={() => startMove(r)}>Change time</button>}
            {r.host_id === myId && <button data-testid={`mt-end-${r.meeting_id}`} className="text-xs underline" onClick={() => (r.starts_at ? void cancel(r) : endMeeting(r))}>{r.starts_at ? "Cancel" : "End"}</button>}</>}
        </List>
        <List title="Ended" rows={ended} myId={myId} viewerTz={viewerTz} empty="Nothing here yet.">
          {(r) => r.host_id === myId ? <>{!r.cancelled_at && r.ended_at && Date.now() - new Date(r.ended_at).getTime() < REOPEN_WINDOW_MS && <button data-testid={`mt-reopen-${r.meeting_id}`} className="text-xs underline" onClick={() => act("meeting_reopen", r.meeting_id, "Meeting reopened. Use Join to go back in.")}>Reopen</button>}<button data-testid={`mt-delete-${r.meeting_id}`} className="text-xs text-red-700 underline" onClick={() => act("meeting_delete", r.meeting_id, "Meeting deleted")}><Trash2 className="mr-1 inline h-3 w-3" />Delete</button></> : null}
        </List>
      </main>
    </div>
  );
}

function List({ title, rows, empty, myId, viewerTz, children }: { title: string; rows: Row[]; empty: string; myId: string; viewerTz: string; children: (r: Row) => React.ReactNode }) {
  return (
    <section className="space-y-2"><h2 className="font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="text-sm text-slate-600">{empty}</p> : (
        <ul className="divide-y rounded-lg border bg-white">{rows.map((r) => (
          <li key={r.meeting_id} data-testid="mt-row" className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <span className="font-medium">{r.title}</span><span className="rounded bg-slate-100 px-2 py-0.5 text-xs">{KIND_LABEL[r.kind]}</span>
            {r.cancelled_at && <span data-testid="mt-cancelled" className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">Cancelled</span>}<span className="text-xs text-slate-500" data-testid="mt-when">{r.starts_at ? formatWhen(r.starts_at, viewerTz, r.timezone) : new Date(r.created_at).toLocaleString()}{r.series_id ? ` · meeting ${r.series_index} of a series` : ""}{r.host_id === myId ? " · you started it" : ""}</span>
            {r.starts_at && r.status === "open" && ["soon", "now"].includes(reminderState(r.starts_at, r.duration_minutes)) && <span data-testid="mt-soon" className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">{reminderState(r.starts_at, r.duration_minutes) === "now" ? "On now" : "Starting soon"}</span>}
            <span className="ml-auto flex items-center gap-3">{children(r)}</span>
          </li>))}</ul>)}
    </section>
  );
}

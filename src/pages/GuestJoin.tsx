import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import MeetingRoom from "@/pages/MeetingRoom";
import { MeetingClientProvider, type MeetingClient } from "@/components/meeting/MeetingClientContext";
import { GuestError, UUID, createGuestClient, forgetGuest, guestJoin, guestLeaveEmail, guestRejoin, loadGuest, refreshInMs, saveGuest, tokenFromHash, GUEST_MESSAGES, type GuestPass } from "@/lib/meeting/guest";

/** the page a guest lands on from a meeting link: a name, then the same meeting room as everyone else, speaking to the database with the guest's own pass */
export default function GuestJoin() {
  const { id = "" } = useParams();
  const [token, setLinkToken] = useState<string | null>(() => tokenFromHash(window.location.hash));
  useEffect(() => { const on = () => setLinkToken(tokenFromHash(window.location.hash)); window.addEventListener("hashchange", on); return () => window.removeEventListener("hashchange", on); }, []);
  const [phase, setPhase] = useState<"checking" | "name" | "in" | "error">("checking");
  const [error, setError] = useState<string | null>(null); const [name, setName] = useState(""); const [mail, setMail] = useState(""); const [busy, setBusy] = useState(false);
  const [mc, setMc] = useState<MeetingClient | null>(null);
  const setTokenRef = useRef<((t: string) => void) | null>(null); const secretRef = useRef<{ guest_id: string; secret: string; name: string } | null>(null);

  const enter = useCallback((pass: GuestPass, identity: { guest_id: string; secret: string; name: string }) => {
    const { client, setToken } = createGuestClient(pass.access_token);
    setTokenRef.current = setToken; secretRef.current = identity;
    setMc({ client, db: client as unknown as MeetingClient["db"], myId: pass.guest_id, myName: identity.name, isGuest: true });
    setPhase("in");
    return pass.expires_at;
  }, []);

  useEffect(() => {
    if (!UUID.test(id)) { setError(GUEST_MESSAGES.link_invalid); setPhase("error"); return; }
    const stored = loadGuest(id);
    if (stored) {
      guestRejoin(id, stored).then((p) => enter(p, stored)).catch((e: GuestError) => {
        if (e.code === "link_invalid") forgetGuest(id);
        if (e.code === "link_invalid" && token) setPhase("name"); else { setError(e.message); setPhase("error"); }
      });
    } else if (token) setPhase("name");
    else { setError(GUEST_MESSAGES.link_invalid); setPhase("error"); }
  }, [id, token, enter]);
  useEffect(() => { if (phase === "error" && token) { setError(null); setPhase("name"); } }, [token]);       // eslint-disable-line react-hooks/exhaustive-deps

  // a fresh pass before the old one runs out, for a long meeting
  useEffect(() => {
    if (phase !== "in") return;
    let stop = false; let timer: ReturnType<typeof setTimeout>;
    const schedule = (expiresAt: number) => { timer = setTimeout(async () => { try { const p = await guestRejoin(id, secretRef.current!); if (stop) return; setTokenRef.current?.(p.access_token); schedule(p.expires_at); } catch { /* the meeting may be over; the room says so itself */ } }, refreshInMs(expiresAt)); };
    schedule(Math.floor(Date.now() / 1000) + 3 * 60 * 60);
    return () => { stop = true; clearTimeout(timer); };
  }, [phase, id]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (!token || !name.trim()) return; setBusy(true); setError(null);
    try { const p = await guestJoin(id, token, name.trim()); const identity = { guest_id: p.guest_id, secret: p.secret!, name: p.name }; saveGuest(id, identity); enter(p, identity); if (mail.trim()) { const { client } = createGuestClient(p.access_token); void guestLeaveEmail(client, id, mail); } }
    catch (err) { setError((err as GuestError).message); } finally { setBusy(false); }
  };

  if (phase === "in" && mc) return <MeetingClientProvider value={mc}><MeetingRoom /></MeetingClientProvider>;
  return (
    <div className="grid min-h-screen place-items-center bg-slate-950 p-4 text-white" data-testid="guest-join">
      <div className="w-full max-w-sm space-y-4 rounded-lg bg-slate-900 p-6">
        <h1 className="text-xl font-semibold">Join the meeting</h1>
        {phase === "checking" && <p className="text-slate-300">One moment…</p>}
        {phase === "name" && (
          <form onSubmit={submit} className="space-y-3">
            <p className="text-sm text-slate-300">You do not need an account. Tell the others your name; the host will let you in.</p>
            <label className="block text-sm"><span className="mb-1 block">Your name</span><input data-testid="guest-name" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded bg-slate-800 p-2 text-white" /></label>
            <label className="block text-sm"><span className="mb-1 block">Email me the minutes <span className="text-slate-400">(optional)</span></span><input data-testid="guest-email" type="email" maxLength={254} autoComplete="email" value={mail} onChange={(e) => setMail(e.target.value)} className="w-full rounded bg-slate-800 p-2 text-white" /><span className="mt-1 block text-xs text-slate-400">Used only to send you the notes of this one meeting.</span></label>
            <button data-testid="guest-continue" disabled={busy || !name.trim()} className="w-full rounded bg-indigo-600 px-4 py-2 font-semibold disabled:opacity-50">{busy ? "One moment…" : "Continue"}</button>
          </form>)}
        {error && <p role="alert" data-testid="guest-error" className="text-sm text-amber-200">{error}</p>}
      </div>
    </div>
  );
}

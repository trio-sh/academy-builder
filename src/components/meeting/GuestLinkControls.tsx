import { useCallback, useEffect, useState } from "react";
import { Link2 } from "lucide-react";
import { toast } from "sonner";
import { explain } from "@/lib/meeting/logic";
import { guestLinkUrl } from "@/lib/meeting/guest";
import { useMeetingClient } from "./MeetingClientContext";

/** the host's controls for a meeting's guest link: see it, copy it, turn it off, make a new one (which stops the old one working) */
export function GuestLinkControls({ meetingId, tone = "dark" }: { meetingId: string; tone?: "dark" | "light" }) {
  const { db } = useMeetingClient();
  const [url, setUrl] = useState<string | null>(null); const [on, setOn] = useState<boolean | null>(null); const [busy, setBusy] = useState(false);
  const btn = tone === "dark" ? "rounded bg-slate-700 px-2 py-1 text-xs" : "rounded border px-2 py-1 text-xs";
  const refresh = useCallback(async () => { const { data } = await db.rpc("meeting_link_state", { p_meeting: meetingId }); setOn(data === true); }, [db, meetingId]);
  useEffect(() => { void refresh(); }, [refresh]);
  const get = async (renew: boolean) => {
    setBusy(true); const { data, error } = await db.rpc("meeting_link_get", { p_meeting: meetingId, p_renew: renew }); setBusy(false);
    if (error) { toast.error(explain(error.message)); return null; }
    const row = Array.isArray(data) ? data[0] : data; const u = guestLinkUrl(window.location.origin, meetingId, row.token); setUrl(u); setOn(true); return u;
  };
  const copy = async () => { const u = url ?? (await get(false)); if (!u) return; try { await navigator.clipboard.writeText(u); toast.success("Guest link copied"); } catch { toast("Copy the link from the box"); } };
  return (
    <div className="space-y-2 border-b border-white/10 pb-3 text-sm" data-testid="guest-link-controls">
      <div className="flex items-center gap-2"><Link2 className="h-4 w-4" /><strong>Guest link</strong><span data-testid="guest-link-state" className={on ? "text-emerald-400" : "text-slate-400"}>{on === null ? "" : on ? "on" : "off"}</span></div>
      <p className={tone === "dark" ? "text-xs text-slate-400" : "text-xs text-slate-500"}>Anyone with this link can ask to join, without an account. You let each person in.</p>
      {url && <input data-testid="guest-link-url" readOnly value={url} onFocus={(e) => e.currentTarget.select()} className={`w-full rounded border p-1 text-xs ${tone === "dark" ? "border-white/10 bg-slate-800" : "bg-white"}`} />}
      <div className="flex flex-wrap gap-2">
        <button data-testid="guest-link-copy" disabled={busy} className={btn} onClick={copy}>{on ? "Copy the guest link" : "Make and copy a guest link"}</button>
        {on && <button data-testid="guest-link-renew" disabled={busy} className={btn} onClick={async () => { if (window.confirm("Make a new link? The old one stops working.")) { await get(true); toast.success("New link made. The old one no longer works."); } }}>New link</button>}
        {on && <button data-testid="guest-link-revoke" disabled={busy} className={btn} onClick={async () => { const { error } = await db.rpc("meeting_link_revoke", { p_meeting: meetingId }); if (error) toast.error(explain(error.message)); else { setOn(false); setUrl(null); toast.success("The guest link is off"); } }}>Turn the link off</button>}
      </div>
    </div>
  );
}

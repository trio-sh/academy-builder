import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { reminderState } from "@/lib/meeting/schedule";

const db = supabase as unknown as { from: (t: string) => any };
const seen = (key: string) => { try { return sessionStorage.getItem(key) === "1"; } catch { return false; } };
const mark = (key: string) => { try { sessionStorage.setItem(key, "1"); } catch { /* shown again next time, which is harmless */ } };

/** a reminder, wherever the person is in the app: once when a meeting they are in starts within 15 minutes, and once when it is on */
export default function MeetingReminders() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (!user?.id || pathname.startsWith("/meet/")) return;
    let on = true;
    const check = async () => {
      const { data } = await db.from("meetings").select("meeting_id,title,starts_at,duration_minutes").eq("status", "open").not("starts_at", "is", null).order("starts_at").limit(30);
      if (!on) return;
      for (const m of data ?? []) {
        const state = reminderState(m.starts_at, m.duration_minutes);
        if (state !== "soon" && state !== "now") continue;
        const key = `meeting-reminder:${m.meeting_id}:${state}`; if (seen(key)) continue; mark(key);
        const mins = Math.max(0, Math.round((new Date(m.starts_at).getTime() - Date.now()) / 60000));
        toast(state === "soon" ? `“${m.title}” starts in ${mins} minute${mins === 1 ? "" : "s"}` : `“${m.title}” is starting now`, { duration: 20000, action: { label: "Join", onClick: () => navigate(`/meet/${m.meeting_id}`) } });
      }
    };
    void check(); const t = setInterval(check, 30000);
    return () => { on = false; clearInterval(t); };
  }, [user?.id, pathname, navigate]);
  return null;
}

// Edge function entry for meeting notes. The AI service is called from here, never from the browser. See handler.ts.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { handle, type Deps, type Loaded } from "./handler.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const AI_URL = Deno.env.get("NOTES_AI_URL") ?? "https://api.a0.dev/ai/llm";

const deps: Deps = {
  now: () => new Date(),
  getUser: async (a) => { const { data } = await createClient(URL_, ANON, { global: { headers: { Authorization: a } }, auth: { persistSession: false } }).auth.getUser(); return data.user ? { id: data.user.id } : null; },
  load: async (id): Promise<Loaded | null> => {
    const { data: m } = await admin.from("meetings").select("meeting_id,title,kind,host_id,status,starts_at,created_at").eq("meeting_id", id).maybeSingle();
    if (!m) return null;
    const [{ data: caps }, { data: notes }] = await Promise.all([
      admin.from("meeting_captions").select("speaker_id,body,spoken_at").eq("meeting_id", id).gt("expires_at", new Date().toISOString()).order("caption_id").limit(3000),
      admin.from("meeting_notes").select("made_at").eq("meeting_id", id).maybeSingle(),
    ]);
    const { data: adm } = await admin.from("meeting_admissions").select("user_id").eq("meeting_id", id).eq("status", "admitted");
    const ids = [...new Set([...(caps ?? []).map((c: { speaker_id: string | null }) => c.speaker_id), ...(adm ?? []).map((a: { user_id: string }) => a.user_id)].filter(Boolean))] as string[];
    const { data: profs } = ids.length ? await admin.from("profiles").select("id,first_name,last_name,email").in("id", ids) : { data: [] };
    const nm = new Map((profs ?? []).map((p: { id: string; first_name: string | null; last_name: string | null; email: string | null }) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || p.email?.split("@")[0] || "Speaker"]));
    if (ids.length) { const { data: gs } = await admin.from("meeting_guests").select("guest_id,display_name").in("guest_id", ids); for (const g of gs ?? []) nm.set(g.guest_id, g.display_name); }       // guests have no account: their name is the one they gave
    return { host_id: m.host_id, title: m.title, kind: m.kind, status: m.status, last_notes_at: notes?.made_at ?? null,
      attendees: (adm ?? []).map((a: { user_id: string }) => String(nm.get(a.user_id) ?? "Attendee")), date: String(m.starts_at ?? m.created_at ?? "").slice(0, 10),
      lines: (caps ?? []).map((c: { speaker_id: string | null; body: string; spoken_at: string }) => ({ speaker: (c.speaker_id && nm.get(c.speaker_id)) || "Speaker", text: c.body, at: c.spoken_at })) };
  },
  complete: async (messages) => {
    const r = await fetch(AI_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }), signal: AbortSignal.timeout(45_000) });
    if (!r.ok) throw new Error("ai_" + r.status);
    const j = await r.json();
    return j?.completion;
  },
  save: async (id, body, by) => {
    const { error } = await admin.from("meeting_notes").upsert({ meeting_id: id, body, made_by: by, made_at: new Date().toISOString(), source: "ai" });
    if (error) throw error;
  },
};
Deno.serve((req) => handle(req, deps));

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
    const [{ data: tpl }, { data: invs }] = await Promise.all([admin.from("minutes_templates").select("scope,sections").in("scope", [m.kind, "default"]), admin.from("meeting_guest_invites").select("email,name").eq("meeting_id", id).is("joined_at", null)]);
    const outline = ((tpl ?? []) as { scope: string; sections: unknown }[]).find((t) => t.scope === m.kind)?.sections ?? ((tpl ?? []) as { scope: string; sections: unknown }[]).find((t) => t.scope === "default")?.sections;          // the outline set for this kind of meeting, else for all, else the standard one
    const [{ data: att }, { data: mem }] = await Promise.all([admin.from("meeting_attendance").select("person_id,display_name,is_guest,member_role,first_joined_at,last_seen_at,left_at,seconds").eq("meeting_id", id).order("first_joined_at"), admin.from("meeting_members").select("user_id,member_role").eq("meeting_id", id)]);
    const { data: pl } = await admin.from("meeting_polls").select("question,options,counts,voters,multiple,anonymous,status").eq("meeting_id", id).order("seq").limit(30);
    const polls = (pl ?? []).map((p: { question: string; options: unknown; counts: unknown; voters: number; multiple: boolean; anonymous: boolean; status: string }) => ({ question: p.question, options: (Array.isArray(p.options) ? p.options : []).map(String), counts: (Array.isArray(p.counts) ? p.counts : []).map(Number), voters: Number(p.voters) || 0, multiple: !!p.multiple, anonymous: !!p.anonymous, open: p.status === "open" }));
    const ids = [...new Set([...(caps ?? []).map((c: { speaker_id: string | null }) => c.speaker_id), ...(adm ?? []).map((a: { user_id: string }) => a.user_id), ...(mem ?? []).map((r: { user_id: string }) => r.user_id)].filter(Boolean))] as string[];
    const { data: profs } = ids.length ? await admin.from("profiles").select("id,first_name,last_name,email").in("id", ids) : { data: [] };
    const nm = new Map((profs ?? []).map((p: { id: string; first_name: string | null; last_name: string | null; email: string | null }) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || p.email?.split("@")[0] || "Speaker"]));
    if (ids.length) { const { data: gs } = await admin.from("meeting_guests").select("guest_id,display_name").in("guest_id", ids); for (const g of gs ?? []) nm.set(g.guest_id, g.display_name); }       // guests have no account: their name is the one they gave
    return { host_id: m.host_id, title: m.title, kind: m.kind, status: m.status, last_notes_at: notes?.made_at ?? null,
      attendees: (adm ?? []).map((a: { user_id: string }) => String(nm.get(a.user_id) ?? "Attendee")), date: String(m.starts_at ?? m.created_at ?? "").slice(0, 10),
      present: (att ?? []).map((a: { display_name: string; is_guest: boolean; member_role: string; first_joined_at: string; last_seen_at: string; left_at: string | null; seconds: number }) => ({ name: a.display_name, role: a.member_role === "host" ? "host" as const : "guest" as const, isGuest: a.is_guest, joinedAt: a.first_joined_at, leftAt: a.left_at ?? a.last_seen_at, minutes: Math.floor((a.seconds + 30) / 60) })),
      polls,
      invited: [...(mem ?? []).map((r: { user_id: string }) => String(nm.get(r.user_id) ?? "Invited person")), ...((invs ?? []) as { email: string; name: string | null }[]).map((i) => i.name ?? i.email)],
      sections: outline as never,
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

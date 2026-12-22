// Edge function entry for the wrap-up after a meeting. Called on a schedule by the database (with WRAPUP_SECRET) and by the host when they end a meeting. See handler.ts.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { handle, type Deps, type Loaded } from "./handler.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SECRET = Deno.env.get("WRAPUP_SECRET") ?? "";
const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
const AI_URL = Deno.env.get("NOTES_AI_URL") ?? "https://api.a0.dev/ai/llm";
const same = (a: string, b: string) => { if (!a || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };

const deps: Deps = {
  isServer: (req) => {
    const key = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if ((SECRET !== "" && same(req.headers.get("x-wrapup-secret") ?? "", SECRET)) || same(key, SERVICE)) return true;
    // the gateway has already checked the signature of a pass; the server's own pass names the service role
    try { return JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role === "service_role"; } catch { return false; }
  },
  getUser: async (a) => { const { data } = await createClient(URL_, ANON, { global: { headers: { Authorization: a } }, auth: { persistSession: false } }).auth.getUser(); return data.user ? { id: data.user.id } : null; },
  claim: async (limit, meetingId) => { const { data, error } = await admin.rpc("meeting_wrapup_claim", { p_limit: limit, p_meeting: meetingId }); if (error) throw error; return (data ?? []).map((r: { meeting_id: string }) => r.meeting_id); },
  load: async (id): Promise<Loaded | null> => {
    const { data: m } = await admin.from("meetings").select("meeting_id,title,kind,host_id,wrapup_posted_at,wrapup_emailed_at,starts_at,created_at").eq("meeting_id", id).maybeSingle();
    if (!m) return null;
    const [{ data: caps }, { data: notes }] = await Promise.all([
      admin.from("meeting_captions").select("speaker_id,body,spoken_at").eq("meeting_id", id).gt("expires_at", new Date().toISOString()).order("caption_id").limit(3000),
      admin.from("meeting_notes").select("body").eq("meeting_id", id).maybeSingle(),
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
    return { host_id: m.host_id, title: m.title, kind: m.kind, notes: notes?.body ?? null, posted: !!m.wrapup_posted_at, emailed: !!m.wrapup_emailed_at,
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
    return (await r.json())?.completion;
  },
  saveNotes: async (id, body) => { const { error } = await admin.from("meeting_notes").upsert({ meeting_id: id, body, made_by: null, made_at: new Date().toISOString(), source: "ai" }); if (error) throw error; },
  postToForum: async (id, title, body) => {
    const { data: ch } = await admin.from("board_forum_channels").select("channel_id").eq("slug", "general").maybeSingle();
    if (!ch) throw new Error("no_channel");
    const { error } = await admin.from("board_forum_posts").insert({ channel_id: ch.channel_id, kind: "meeting_summary", meeting_id: id, title: `Meeting notes: ${title}`.slice(0, 200), body });
    if (error && error.code !== "23505") throw error;                                    // already posted is fine
  },
  emailSummary: async (id) => {
    try {
      const r = await fetch(`${URL_}/functions/v1/send-email`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE}`, apikey: SERVICE }, body: JSON.stringify({ kind: "meeting_summary", meeting_id: id }), signal: AbortSignal.timeout(60_000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return { sent: 0, attendees: 0, ok: false, error: `send-email answered ${r.status}: ${String(j?.error ?? j?.message ?? j?.msg ?? "").slice(0, 100)}` };
      return { sent: Number(j?.sent ?? 0), attendees: Number(j?.sent ?? 0) + (Array.isArray(j?.failed) ? j.failed.length : 0), ok: true };
    } catch (e) { return { sent: 0, attendees: 0, ok: false, error: `send-email not reached: ${String((e as Error)?.message ?? e).slice(0, 100)}` }; }
  },
  note: async (id, text) => { await admin.rpc("meeting_wrapup_note", { p_meeting: id, p_error: text }); },
  sweepRecordings: async () => {
    await admin.rpc("meeting_recording_sweep");
    const { data } = await admin.rpc("meeting_recording_expired", { p_limit: 100 });
    const byRecording = new Map<string, string[]>(); for (const r of (data ?? []) as { recording_id: string; path: string }[]) byRecording.set(r.recording_id, [...(byRecording.get(r.recording_id) ?? []), r.path]);
    for (const [rid, paths] of byRecording) { const { error } = await admin.storage.from("meeting-recordings").remove(paths); if (!error) await admin.rpc("meeting_recording_forget", { p_recording: rid }); }          // forget only once the files are gone
  },
  finish: async (id, status, posted, emailed) => { await admin.rpc("meeting_wrapup_finish", { p_meeting: id, p_status: status, p_posted: posted, p_emailed: emailed }); },
};
Deno.serve((req) => handle(req, deps));

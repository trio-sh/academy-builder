// Edge function entry for the app's email. SMTP settings are function secrets (SMTP_HOST, SMTP_PORT, SMTP_USERNAME, SMTP_PASSWORD, SMTP_FROM_EMAIL, SMTP_FROM_NAME, APP_URL); never in source.
// Port 465 uses implicit TLS, any other port STARTTLS. See handler.ts for what may be sent, and to whom.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { handle, type Deps, type LoadedMeeting, type LoadedSummary } from "./handler.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
const cfg = () => {
  const host = Deno.env.get("SMTP_HOST"), port = Number(Deno.env.get("SMTP_PORT")), username = Deno.env.get("SMTP_USERNAME"), password = Deno.env.get("SMTP_PASSWORD");
  if (!host || !port || !username || !password) throw new Error("smtp_not_configured");
  return { host, port, username, password, fromEmail: Deno.env.get("SMTP_FROM_EMAIL") ?? username, fromName: Deno.env.get("SMTP_FROM_NAME") ?? "The 3rd Academy" };
};
const same = (a: string, b: string) => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
const nameOf = (p: { first_name?: string | null; last_name?: string | null; email?: string | null } | null | undefined) => [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || p?.email?.split("@")[0] || "";

const deps: Deps = {
  appUrl: Deno.env.get("APP_URL") ?? "https://the3rdacademy.com",
  now: () => new Date(),
  // the gateway (verify_jwt) has already checked the signature of a JWT; the server's own key is either the same string or a signed token whose role is service_role
  isServiceKey: (a) => { const t = a.replace(/^Bearer\s+/i, ""); if (same(t, SERVICE)) return true; try { const p = JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); return p.role === "service_role"; } catch { return false; } },
  getUser: async (a) => { const { data } = await createClient(URL_, ANON, { global: { headers: { Authorization: a } }, auth: { persistSession: false } }).auth.getUser(); return data.user ? { id: data.user.id } : null; },
  loadMeeting: async (id, only): Promise<LoadedMeeting | null> => {
    const { data: m } = await admin.from("meetings").select("meeting_id,kind,title,host_id,status,waiting_room,series_id,cancelled_at").eq("meeting_id", id).maybeSingle();
    if (!m) return null;
    const occQuery = m.series_id && !only ? admin.from("meetings").select("meeting_id,starts_at,duration_minutes,timezone,series_index,schedule_version").eq("series_id", m.series_id).eq("host_id", m.host_id).eq("status", "open") : admin.from("meetings").select("meeting_id,starts_at,duration_minutes,timezone,series_index,schedule_version").eq("meeting_id", id);
    const [{ data: occ }, { data: mem }] = await Promise.all([occQuery, admin.from("meeting_members").select("user_id,member_role").eq("meeting_id", id)]);
    const ids = [m.host_id, ...(mem ?? []).map((r: { user_id: string }) => r.user_id)];
    const { data: profs } = await admin.from("profiles").select("id,email,first_name,last_name,is_active").in("id", ids);
    const byId = new Map((profs ?? []).map((p: { id: string }) => [p.id, p]));
    const guests = (mem ?? []).filter((r: { member_role: string }) => r.member_role === "guest").map((r: { user_id: string }) => { const p = byId.get(r.user_id) as { email: string | null; is_active: boolean; first_name: string | null; last_name: string | null } | undefined; return { id: r.user_id, email: p?.is_active === false ? null : p?.email ?? null, name: nameOf(p) }; });
    return { host_id: m.host_id, host_name: nameOf(byId.get(m.host_id) as never), status: m.status, cancelled: !!m.cancelled_at, guests, mail: { kind: m.kind, title: m.title, waiting_room: m.waiting_room, occurrences: occ ?? [] } };
  },
  loadSummary: async (id): Promise<LoadedSummary | null> => {
    const { data: m } = await admin.from("meetings").select("meeting_id,kind,title,host_id").eq("meeting_id", id).maybeSingle();
    if (!m) return null;
    const [{ data: notes }, { data: adm }] = await Promise.all([admin.from("meeting_notes").select("body").eq("meeting_id", id).maybeSingle(), admin.from("meeting_admissions").select("user_id").eq("meeting_id", id).eq("status", "admitted")]);
    const ids = (adm ?? []).map((r: { user_id: string }) => r.user_id);
    const { data: profs } = ids.length ? await admin.from("profiles").select("id,email,first_name,last_name,is_active").in("id", ids) : { data: [] };
    return { host_id: m.host_id, title: m.title, kind: m.kind, notes: notes?.body ?? null,
      attendees: (profs ?? []).map((p: { id: string; email: string | null; first_name: string | null; last_name: string | null; is_active: boolean }) => ({ id: p.id, email: p.is_active === false ? null : p.email, name: nameOf(p) })) };
  },
  sentSince: async (sender, since, meetingId) => {
    let q = admin.from("app_email_log").select("id", { count: "exact", head: true }).eq("sent_by", sender).eq("status", "sent").gte("sent_at", since);
    if (meetingId) q = q.eq("meeting_id", meetingId);
    const { count } = await q; return count ?? 0;
  },
  log: async (e) => { await admin.from("app_email_log").insert(e); },
  send: async (mail) => {
    const c = cfg();
    const client = new SMTPClient({ connection: { hostname: c.host, port: c.port, tls: c.port === 465, auth: { username: c.username, password: c.password } } });
    try {
      await client.send({
        from: `${c.fromName} <${c.fromEmail}>`, to: mail.toName ? `${mail.toName.replace(/[<>"\r\n]/g, "")} <${mail.to}>` : mail.to, subject: mail.subject, content: mail.text ?? "", html: mail.html,
        attachments: mail.attachments?.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType, encoding: "text" as const })),
      });
    } finally { try { await client.close(); } catch { /* already closed */ } }
  },
};
Deno.serve((req) => handle(req, deps));

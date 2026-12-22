// Edge function entry for the app's email. SMTP settings are function secrets (SMTP_HOST, SMTP_PORT, SMTP_USERNAME, SMTP_PASSWORD, SMTP_FROM_EMAIL, SMTP_FROM_NAME, APP_URL); never in source.
// Port 465 uses implicit TLS, any other port STARTTLS. See handler.ts for what may be sent, and to whom.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { handle, isServerToken, type Deps, type LoadedMeeting, type LoadedSummary } from "./handler.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
const cfg = () => {
  const host = Deno.env.get("SMTP_HOST"), port = Number(Deno.env.get("SMTP_PORT")), username = Deno.env.get("SMTP_USERNAME"), password = Deno.env.get("SMTP_PASSWORD");
  if (!host || !port || !username || !password) throw new Error("smtp_not_configured");
  return { host, port, username, password, fromEmail: Deno.env.get("SMTP_FROM_EMAIL") ?? username, fromName: Deno.env.get("SMTP_FROM_NAME") ?? "The 3rd Academy" };
};
const nameOf = (p: { first_name?: string | null; last_name?: string | null; email?: string | null } | null | undefined) => [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || p?.email?.split("@")[0] || "";

const deps: Deps = {
  appUrl: Deno.env.get("APP_URL") ?? "https://the3rdacademy.com",
  now: () => new Date(),
  // the gateway (verify_jwt) has already checked the signature of a JWT; the server's own key is either the same string or a signed token whose role is service_role
  // this function checks its own callers (it is deployed without the gateway's token check, because the project's keys are the new secret and publishable kind, which are not signed tokens): the server by its exact secret key, a person by their sign-in
  isServiceKey: (a) => isServerToken(a, SERVICE),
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
    const { data: invs } = await admin.from("meeting_guest_invites").select("email,name,token,emailed_at").eq("meeting_id", id).order("created_at");
    const hp = byId.get(m.host_id) as { email: string | null; is_active: boolean } | undefined;
    return { host_id: m.host_id, host_name: nameOf(byId.get(m.host_id) as never), host: { id: m.host_id, email: hp?.is_active === false ? null : hp?.email ?? null, name: nameOf(hp as never) }, invites: ((invs ?? []) as { email: string; name: string | null; token: string; emailed_at: string | null }[]).map((i) => ({ email: i.email, name: i.name ?? "", token: i.token, emailed: !!i.emailed_at })),
      status: m.status, cancelled: !!m.cancelled_at, guests, mail: { kind: m.kind, title: m.title, waiting_room: m.waiting_room, occurrences: occ ?? [] } };
  },
  loadSummary: async (id): Promise<LoadedSummary | null> => {
    const { data: m } = await admin.from("meetings").select("meeting_id,kind,title,host_id").eq("meeting_id", id).maybeSingle();
    if (!m) return null;
    const [{ data: notes }, { data: adm }] = await Promise.all([admin.from("meeting_notes").select("body").eq("meeting_id", id).maybeSingle(), admin.from("meeting_admissions").select("user_id").eq("meeting_id", id).eq("status", "admitted")]);
    const ids = (adm ?? []).map((r: { user_id: string }) => r.user_id);
    const { data: profs } = ids.length ? await admin.from("profiles").select("id,email,first_name,last_name,is_active").in("id", ids) : { data: [] };
    const { data: gs } = ids.length ? await admin.from("meeting_guests").select("guest_id,display_name,email").eq("meeting_id", id).in("guest_id", ids) : { data: [] };       // people without an account who joined by a personal link: their address is the one they were invited at
    const guestPeople = ((gs ?? []) as { guest_id: string; display_name: string; email: string | null }[]).map((g) => ({ id: g.guest_id, email: g.email, name: g.display_name, guest: true }));
    return { host_id: m.host_id, title: m.title, kind: m.kind, notes: notes?.body ?? null,
      attendees: [...guestPeople, ...(profs ?? []).map((p: { id: string; email: string | null; first_name: string | null; last_name: string | null; is_active: boolean }) => ({ id: p.id, email: p.is_active === false ? null : p.email, name: nameOf(p) }))] };
  },
  sentSince: async (sender, since, meetingId) => {
    let q = admin.from("app_email_log").select("id", { count: "exact", head: true }).eq("sent_by", sender).eq("status", "sent").gte("sent_at", since);
    if (meetingId) q = q.eq("meeting_id", meetingId);
    const { count } = await q; return count ?? 0;
  },
  log: async (e) => { await admin.from("app_email_log").insert(e); },
  markInvited: async (id, emails) => { if (emails.length) await admin.from("meeting_guest_invites").update({ emailed_at: new Date().toISOString() }).eq("meeting_id", id).in("email", emails); },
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

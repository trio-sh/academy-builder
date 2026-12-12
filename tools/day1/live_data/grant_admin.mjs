#!/usr/bin/env node
/**
 * Grants (or, with --rollback, withdraws) the administrator desk for one named person on the live project, the same way the existing administrator fixture holds it:
 * profile role 'admin' plus an administrator-granted 'oversight_administrator' role assignment. Creates the sign-in account first if there is none (random password, never
 * stored or printed; the person sets their own through a password-reset email, which --invite sends).
 *
 *   SBP=<token> SUPABASE_PROJECT_REF=<ref> node tools/day1/live_data/grant_admin.mjs --email a@b.c --name "First Last" [--invite] [--rollback] [--record FILE]
 *
 * --rollback records a revocation of the role assignment (assignments are append-only; a revocation is its own row) and returns the profile to 'candidate'. --fixture allows a *.test address (rehearsal only).
 * Refuses to run for a *.test address (fixtures have their own script) and prints nothing secret.
 */
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const arg = (k) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : undefined; };
const SBP = process.env.SBP, REF = process.env.SUPABASE_PROJECT_REF;
const email = (arg("--email") || "").trim().toLowerCase(), name = (arg("--name") || "").trim();
const ROLLBACK = process.argv.includes("--rollback"), INVITE = process.argv.includes("--invite"), RECORD = arg("--record");
if (!SBP || !REF || !email || !name) { console.error("need SBP, SUPABASE_PROJECT_REF, --email, --name"); process.exit(2); }
if (/@t3a\.test$/.test(email) && !process.argv.includes("--fixture")) { console.error("refusing: fixture address (use --fixture to rehearse)"); process.exit(2); }
const [first, ...rest] = name.split(/\s+/); const last = rest.join(" ") || "-";
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const H0 = { Authorization: `Bearer ${SBP}`, "Content-Type": "application/json", "User-Agent": "t3a-live-apply/1" };

async function sql(query) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, { method: "POST", headers: H0, body: JSON.stringify({ query }) });
  const t = await r.text(); if (!r.ok) throw new Error(`sql failed: ${t.slice(0, 500)}`); return JSON.parse(t);
}
const keys = await (await fetch(`https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`, { headers: H0 })).json();
const KEY = (keys.find((x) => x.type === "secret") || keys.find((x) => x.name === "service_role")).api_key;
const anon = (keys.find((x) => x.type === "publishable") || keys.find((x) => x.name === "anon"))?.api_key;
const base = `https://${REF}.supabase.co`;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const findUser = async () => ((await (await fetch(`${base}/auth/v1/admin/users?filter=${encodeURIComponent(email)}`, { headers: H })).json()).users || []).find((u) => u.email === email);
const state = async (id) => (await sql(`select p.role::text as profile_role, p.is_active, (select array_agg(a.role_code order by a.role_code) from public.t3a_role_assignment a where a.account_id=${q(id)} and not exists (select 1 from public.t3a_role_assignment_revocation r where r.role_assignment_id=a.role_assignment_id)) as roles from public.profiles p where p.id=${q(id)}`))[0] || null;

const record = { at: new Date().toISOString(), project: REF, email, action: ROLLBACK ? "rollback" : "grant" };
let user = await findUser();
record.account_existed = !!user;
const env = (await sql(`select public.t3a_current_env_state()::text as env`))[0].env; record.environment = env;

if (ROLLBACK) {
  if (!user) { console.log("no such account; nothing to roll back"); process.exit(0); }
  record.before = await state(user.id);
  await sql(`
    insert into public.t3a_role_assignment_revocation(role_assignment_id,role_revoked_by,role_revocation_basis)
      select a.role_assignment_id, a.account_id, 'administrator_grant_withdrawn' from public.t3a_role_assignment a
      where a.account_id=${q(user.id)} and a.role_code='oversight_administrator' and not exists (select 1 from public.t3a_role_assignment_revocation r where r.role_assignment_id=a.role_assignment_id);
    update public.profiles set role='candidate'::public.user_role where id=${q(user.id)} and role='admin'::public.user_role;`);
  record.after = await state(user.id);
} else {
  if (!user) {
    const r = await (await fetch(`${base}/auth/v1/admin/users`, { method: "POST", headers: H, body: JSON.stringify({ email, password: randomBytes(18).toString("base64url") + "!9a", email_confirm: true, user_metadata: { first_name: first, last_name: last } }) })).json();
    if (!r.id) throw new Error(`create account failed: ${JSON.stringify(r).slice(0, 200)}`); user = r; record.account_created = true;
  }
  record.before = await state(user.id);
  await sql(`
    insert into public.profiles(id,email,first_name,last_name,role,is_active,onboarding_completed) values (${q(user.id)},${q(email)},${q(first)},${q(last)},'admin'::public.user_role,true,true)
      on conflict (id) do update set role='admin'::public.user_role, is_active=true, onboarding_completed=true;
    insert into public.t3a_role_assignment(account_id,role_code,role_grant_basis,role_granted_by,role_rules_version)
      select ${q(user.id)},'oversight_administrator','administrator_grant',${q(user.id)},'1.0'
      where not exists (select 1 from public.t3a_role_assignment a where a.account_id=${q(user.id)} and a.role_code='oversight_administrator' and not exists (select 1 from public.t3a_role_assignment_revocation r where r.role_assignment_id=a.role_assignment_id));`);
  record.after = await state(user.id);
  // the database's own answer, as that person: is_admin() read under their identity
  const probe = await sql(`begin; select set_config('request.jwt.claims', ${q(JSON.stringify({ sub: user.id, role: "authenticated" }))}, true), set_config('role','authenticated',true); select public.is_admin() as is_admin; rollback;`).catch((e) => [{ error: String(e).slice(0, 200) }]);
  record.is_admin_as_person = probe.find?.((x) => "is_admin" in x)?.is_admin ?? probe;
  if (INVITE) {
    const r = await fetch(`${base}/auth/v1/recover`, { method: "POST", headers: { apikey: anon || KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
    record.reset_email_requested = r.status;
  }
}
console.log(JSON.stringify(record, null, 1));
if (RECORD) writeFileSync(RECORD, JSON.stringify(record, null, 2) + "\n");

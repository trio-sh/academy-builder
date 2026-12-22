/**
 * Guests: people with no account who join a meeting through a link. The link carries the meeting's secret in the part after # (which the browser never sends anywhere); the guest gives a name, the server gives
 * back a short-lived pass and a secret that stays in this browser so a reload brings them back as the same person.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const GUEST_TOKEN = /^[0-9a-f]{64}$/i;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const guestLinkUrl = (origin: string, meetingId: string, token: string) => `${origin.replace(/\/+$/, "")}/join/${meetingId}#k=${token}`;
/** the secret in a link's fragment, or null if there is none or it is not well formed */
export function tokenFromHash(hash: string): string | null {
  const m = /^#?(?:.*&)?k=([^&]*)/.exec(hash); const t = m?.[1] ?? "";
  return GUEST_TOKEN.test(t) ? t.toLowerCase() : null;
}

export interface GuestIdentity { guest_id: string; secret: string; name: string }
const key = (meetingId: string) => `t3a-guest:${meetingId}`;
export function loadGuest(meetingId: string, store: Pick<Storage, "getItem"> | null = safeStore()): GuestIdentity | null {
  try {
    const v = JSON.parse(store?.getItem(key(meetingId)) ?? "null");
    return v && UUID.test(v.guest_id) && /^[0-9a-f]{64}$/i.test(v.secret) && typeof v.name === "string" ? { guest_id: v.guest_id, secret: v.secret, name: v.name.slice(0, 60) } : null;
  } catch { return null; }
}
export function saveGuest(meetingId: string, g: GuestIdentity, store: Pick<Storage, "setItem"> | null = safeStore()) { try { store?.setItem(key(meetingId), JSON.stringify({ guest_id: g.guest_id, secret: g.secret, name: g.name })); } catch { /* private window: they will be asked again */ } }
export function forgetGuest(meetingId: string, store: Pick<Storage, "removeItem"> | null = safeStore()) { try { store?.removeItem(key(meetingId)); } catch { /* nothing to do */ } }
function safeStore(): Storage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }

/** what the server answered, in plain words for the guest */
export const GUEST_MESSAGES: Record<string, string> = {
  link_invalid: "This link is not valid any more. Ask the person who invited you for a new one.",
  name_invalid: "Type your name (up to 60 characters).",
  locked: "The host has locked this meeting, so nobody new can come in.",
  not_started: "This meeting has not started yet. You can come in from 15 minutes before it starts.",
  full: "This meeting is full.",
  too_many: "Too many people have tried to join just now. Wait a minute and try again.",
  refused: "The host has not let you into this meeting.",
  ended: "This meeting is over.",
  unavailable: "The meeting could not be reached right now. Try again in a moment.",
};
export interface GuestPass { guest_id: string; status: "waiting" | "admitted" | string; title: string; name: string; access_token: string; expires_at: number; secret?: string }
export class GuestError extends Error { constructor(readonly code: string) { super(GUEST_MESSAGES[code] ?? GUEST_MESSAGES.unavailable); } }
type Post = (url: string, init: RequestInit) => Promise<{ status: number; json: () => Promise<any> }>;
async function call(url: string, anonKey: string, body: unknown, post: Post): Promise<GuestPass> {
  let r; try { r = await post(`${url}/functions/v1/meeting-guest`, { method: "POST", headers: { "Content-Type": "application/json", apikey: anonKey }, body: JSON.stringify(body) }); } catch { throw new GuestError("unavailable"); }
  const j = await r.json().catch(() => null);
  if (r.status !== 200 || !j?.access_token) throw new GuestError(typeof j?.error === "string" ? j.error : "unavailable");
  return j as GuestPass;
}
const ENV = () => ({ url: import.meta.env.VITE_SUPABASE_URL as string, key: (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY) as string });
export const guestJoin = (meetingId: string, token: string, name: string, post: Post = fetch as never, env = ENV()) => call(env.url, env.key, { action: "join", meeting_id: meetingId, token, name }, post);
export const guestRejoin = (meetingId: string, g: GuestIdentity, post: Post = fetch as never, env = ENV()) => call(env.url, env.key, { action: "rejoin", meeting_id: meetingId, guest_id: g.guest_id, secret: g.secret }, post);

/** a database client that speaks as the guest: every request carries the guest's pass, and the pass can be swapped for a fresh one */
export function createGuestClient(initialToken: string, env = ENV()): { client: SupabaseClient; setToken: (t: string) => void } {
  let token = initialToken;
  const client = createClient(env.url, env.key, { accessToken: async () => token, auth: { persistSession: false, autoRefreshToken: false } } as never);
  return { client, setToken: (t) => { token = t; void client.realtime.setAuth(t); } };
}
/** when to ask for a fresh pass: ten minutes before this one runs out (never sooner than a minute from now) */
export const refreshInMs = (expiresAtSeconds: number, nowMs = Date.now()) => Math.max(60_000, expiresAtSeconds * 1000 - nowMs - 10 * 60_000);

/** the optional address a guest leaves to be sent the minutes; true if it was kept (or nothing was given), false if it is not a valid address or could not be saved */
export async function guestLeaveEmail(client: Pick<SupabaseClient, "rpc">, meetingId: string, email: string): Promise<boolean> {
  const e = email.trim(); if (!e) return true;
  if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(e) || e.length > 254) return false;
  try { const { error } = await client.rpc("meeting_guest_set_email", { p_meeting: meetingId, p_email: e }); return !error; } catch { return false; }
}

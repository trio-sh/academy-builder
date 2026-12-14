// Edge function entry: wires the handler to Supabase and the relay service. The relay key id and token are function secrets (CF_TURN_KEY_ID, CF_TURN_API_TOKEN); they are never sent to the browser.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { handle } from "./handler.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const KEY_ID = Deno.env.get("CF_TURN_KEY_ID") ?? "";
const TOKEN = Deno.env.get("CF_TURN_API_TOKEN") ?? "";
const as = (authorization: string) => createClient(URL_, ANON, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });

Deno.serve((req) => handle(req, {
  getUser: async (a) => {
    const { data } = await as(a).auth.getUser(); if (data.user) return { id: data.user.id };
    // a guest's pass is not an account's: read who it names; the database check below is what proves it (it verifies the pass itself and answers only for this guest)
    try { const p = JSON.parse(atob(a.replace(/^Bearer\s+/i, "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); return p?.role === "meeting_guest" && typeof p.sub === "string" ? { id: p.sub } : null; } catch { return null; }
  },
  canJoin: async (a, meetingId) => { const { data, error } = await as(a).rpc("meeting_can_join", { p_meeting: meetingId }); return !error && data === true; },
  mint: async (ttl) => {
    if (!KEY_ID || !TOKEN) return { ok: false };
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${KEY_ID}/credentials/generate-ice-servers`, {
      method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ ttl }),
    });
    if (!r.ok) return { ok: false };
    const d = await r.json();
    return { ok: true, iceServers: d.iceServers };
  },
}));

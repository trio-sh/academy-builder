// Edge function entry for guests joining by link. Public (no sign-in): the link is the credential. GUEST_JWT_SECRET is the project's signing secret, set as a function secret and never sent anywhere.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { handle, hs256, randomHex, sha256Hex, type Deps } from "./handler.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const sign = hs256(Deno.env.get("GUEST_JWT_SECRET") ?? "");
const first = <T>(d: T | T[] | null): T => (Array.isArray(d) ? d[0] : d) as T;

const deps: Deps = {
  join: async (meetingId, token, name, secretHash) => { const { data, error } = await admin.rpc("meeting_guest_join", { p_meeting: meetingId, p_token: token, p_name: name, p_secret_hash: secretHash }); if (error) throw error; return first(data); },
  rejoin: async (meetingId, guestId, secretHash) => { const { data, error } = await admin.rpc("meeting_guest_rejoin", { p_meeting: meetingId, p_guest: guestId, p_secret_hash: secretHash }); if (error) throw error; return first(data); },
  sign: (claims) => { if (!Deno.env.get("GUEST_JWT_SECRET")) throw new Error("not_configured"); return sign(claims); },
  randomSecret: () => randomHex(32), sha256: sha256Hex, now: () => new Date(),
};
Deno.serve((req) => handle(req, deps));

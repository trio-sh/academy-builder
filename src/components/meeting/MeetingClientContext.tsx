import { createContext, useContext } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { displayName } from "@/lib/meeting/logic";

export type Db = { from: (t: string) => any; rpc: (f: string, a?: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> };
export interface MeetingClient { client: SupabaseClient; db: Db; myId: string; myName: string; isGuest: boolean; role?: string }
const Ctx = createContext<MeetingClient | null>(null);
export const MeetingClientProvider = Ctx.Provider;
/** who is in the meeting and how they reach the database: a signed-in person through the app's own connection, a guest through the one that carries their pass */
export function useMeetingClient(): MeetingClient {
  const ctx = useContext(Ctx); const { user, profile } = useAuth();
  return ctx ?? { client: supabase, db: supabase as unknown as Db, myId: user?.id ?? "", myName: displayName(profile as never), isGuest: false, role: (profile as { role?: string } | null)?.role };
}

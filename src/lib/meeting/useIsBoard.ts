import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

/** whether the signed-in person is on the board (an administrator, or a board member an administrator added). The database decides; this only decides what the screen offers. */
export function useIsBoard(userId: string | undefined): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!userId) { setOn(null); return; }
    let live = true;
    void (supabase as unknown as { rpc: (f: string) => Promise<{ data: unknown; error: unknown }> }).rpc("am_i_board").then(({ data, error }) => { if (live) setOn(error ? false : data === true); });
    return () => { live = false; };
  }, [userId]);
  return on;
}

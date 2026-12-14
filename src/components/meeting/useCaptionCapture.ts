import { useEffect, useRef, useState } from "react";
import { Listener, speechCtor, splitForSend, type ListenState } from "@/lib/meeting/captions";
import { useMeetingClient } from "./MeetingClientContext";

/** takes this person's own words down while `enabled`: the browser's recogniser listens, each finished phrase is sent to the database, which writes it under the signed-in person's name */
export function useCaptionCapture(meetingId: string, enabled: boolean) {
  const { db } = useMeetingClient();
  const [interim, setInterim] = useState(""); const [state, setState] = useState<ListenState>("idle");
  const queue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    const ctor = speechCtor(typeof window === "undefined" ? undefined : (window as never));
    if (!enabled || !ctor) { setInterim(""); return; }
    const l = new Listener({
      ctor, lang: navigator.language || "en-US", onInterim: setInterim, onState: setState,
      onFinal: (text) => { for (const part of splitForSend(text)) queue.current = queue.current.then(async () => { await db.rpc("meeting_add_caption", { p_meeting: meetingId, p_text: part }); }).catch(() => {}); },
    });
    l.start();
    return () => l.stop();
  }, [enabled, meetingId, db]);
  return { interim, state };
}

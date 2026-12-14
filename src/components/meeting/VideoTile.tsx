import { useEffect, useRef } from "react";
import { Hand, MicOff, MonitorUp, Pin, PinOff, VideoOff } from "lucide-react";
import { initials } from "@/lib/meeting/logic";
import type { Quality } from "@/lib/meeting/quality";

const DOT: Record<Quality, string> = { good: "bg-emerald-400", fair: "bg-yellow-400", poor: "bg-orange-500", bad: "bg-red-500" };

/** one person on the call: their picture, or their initials while the camera is off; badges for sound off (or muted by the host), a raised hand and a screen share; a ring while they speak */
export function VideoTile({ id, name, stream, self, muted, hostMuted, cameraOff, sharing, hand, speaking, pinned, onPin, quality, connection, testId, large }: {
  id: string; name: string; stream: MediaStream | null; self?: boolean; muted: boolean; hostMuted?: boolean; cameraOff: boolean; sharing?: boolean; hand?: number | null; speaking?: boolean;
  pinned?: boolean; onPin?: (id: string) => void; quality?: Quality; connection?: string; testId?: string; large?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream; }, [stream]);
  const showVideo = !!stream && (sharing || !cameraOff);
  return (
    <div data-testid={testId} data-speaking={speaking ? "true" : "false"} data-pinned={pinned ? "true" : "false"} data-connection={connection ?? (self ? "self" : "new")} data-quality={quality ?? "good"}
      className={`group relative overflow-hidden rounded-lg bg-slate-900 ${large ? "h-full min-h-0" : "aspect-video"} ${speaking ? "ring-2 ring-emerald-400" : "ring-1 ring-white/10"}`}>
      <video ref={ref} autoPlay playsInline muted={!!self} data-testid={testId ? `${testId}-video` : undefined}
        className={`h-full w-full ${sharing ? "object-contain" : "object-cover"} ${self && !sharing ? "[transform:scaleX(-1)]" : ""} ${showVideo ? "" : "invisible"}`} />
      {!showVideo && <div className="absolute inset-0 grid place-items-center"><span className="grid h-16 w-16 place-items-center rounded-full bg-indigo-600 text-xl font-semibold text-white">{initials(name)}</span></div>}
      {onPin && <button type="button" data-testid={testId ? `${testId}-pin` : undefined} aria-label={pinned ? `Unpin ${name}` : `Pin ${name}`} aria-pressed={!!pinned} onClick={() => onPin(id)}
        className={`absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white ${pinned ? "" : "opacity-0 focus:opacity-100 group-hover:opacity-100"}`}>{pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}</button>}
      {hand != null && <span data-testid={testId ? `${testId}-hand` : undefined} aria-label={`${name} has a hand up, number ${hand}`} className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-amber-400 px-2 py-0.5 text-xs font-bold text-black"><Hand className="h-3.5 w-3.5" />{hand}</span>}
      <div className="absolute bottom-2 left-2 flex max-w-[85%] items-center gap-1.5 rounded bg-black/60 px-2 py-1 text-xs text-white">
        {quality && !self && <span aria-label={`Connection ${quality}`} className={`h-2 w-2 rounded-full ${DOT[quality]}`} />}
        {muted && <MicOff aria-label={hostMuted ? "Muted by the host" : "Sound off"} className="h-3.5 w-3.5 text-red-400" />}
        {cameraOff && !sharing && <VideoOff aria-label="Camera off" className="h-3.5 w-3.5 text-slate-300" />}
        {sharing && <MonitorUp aria-label="Sharing their screen" className="h-3.5 w-3.5 text-emerald-300" />}
        <span className="truncate">{name}{self ? " (you)" : ""}</span>
        {hostMuted && <span className="rounded bg-red-500/80 px-1 text-[10px]">muted by host</span>}
        {!self && connection && connection !== "connected" && <span className="rounded bg-amber-500/80 px-1 text-[10px] text-black">{connection === "new" || connection === "connecting" ? "connecting" : connection}</span>}
      </div>
    </div>
  );
}

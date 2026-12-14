import { useEffect, useRef } from "react";
import { MicOff, MonitorUp, VideoOff } from "lucide-react";
import { initials } from "@/lib/meeting/logic";

/** one person on the call: their picture, or their initials while the camera is off; a small badge for sound off and for sharing the screen */
export function VideoTile({ name, stream, self, muted, cameraOff, sharing, connection, testId }: {
  name: string; stream: MediaStream | null; self?: boolean; muted: boolean; cameraOff: boolean; sharing?: boolean; connection?: string; testId?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream; }, [stream]);
  const showVideo = !!stream && (sharing || !cameraOff);
  return (
    <div data-testid={testId} data-connection={connection ?? (self ? "self" : "new")} className="relative aspect-video overflow-hidden rounded-lg bg-slate-900 ring-1 ring-white/10">
      <video ref={ref} autoPlay playsInline muted={!!self} data-testid={testId ? `${testId}-video` : undefined}
        className={`h-full w-full ${sharing ? "object-contain" : "object-cover"} ${self && !sharing ? "[transform:scaleX(-1)]" : ""} ${showVideo ? "" : "invisible"}`} />
      {!showVideo && <div className="absolute inset-0 grid place-items-center"><span className="grid h-16 w-16 place-items-center rounded-full bg-indigo-600 text-xl font-semibold text-white">{initials(name)}</span></div>}
      <div className="absolute bottom-2 left-2 flex max-w-[85%] items-center gap-1.5 rounded bg-black/60 px-2 py-1 text-xs text-white">
        {muted && <MicOff aria-label="Sound off" className="h-3.5 w-3.5 text-red-400" />}
        {cameraOff && !sharing && <VideoOff aria-label="Camera off" className="h-3.5 w-3.5 text-slate-300" />}
        {sharing && <MonitorUp aria-label="Sharing their screen" className="h-3.5 w-3.5 text-emerald-300" />}
        <span className="truncate">{name}{self ? " (you)" : ""}</span>
        {!self && connection && connection !== "connected" && <span className="rounded bg-amber-500/80 px-1 text-[10px] text-black">{connection === "new" || connection === "connecting" ? "connecting" : connection}</span>}
      </div>
    </div>
  );
}

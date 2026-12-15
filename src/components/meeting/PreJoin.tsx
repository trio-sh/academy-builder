import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff, Video, VideoOff } from "lucide-react";
import { levelOf } from "@/lib/meeting/speaker";
import { BackgroundBlur, LEVELS, loadPrefs, savePrefs, type BlurLevel, type EffectState } from "@/lib/meeting/blur";

/** `blur`: when the person chose a blurred background, the effect already running (the call carries on with it, so there is no moment with the plain picture) and the real camera track it reads from */
export interface PreJoinResult { stream: MediaStream | null; muted: boolean; cameraOff: boolean; note: string | null; blur?: { effect: BackgroundBlur; raw: MediaStreamTrack; level: BlurLevel } | null }

/** the screen before the call: your own picture, how loud you are, which camera and microphone, and whether to come in muted or with the camera off */
export function PreJoin({ title, subtitle, busy, error, onJoin, joinLabel = "Join the meeting" }: { title: string; subtitle?: string | null; busy: boolean; error: string | null; onJoin: (r: PreJoinResult) => void; joinLabel?: string }) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [devices, setDevices] = useState<{ audio: MediaDeviceInfo[]; video: MediaDeviceInfo[] }>({ audio: [], video: [] });
  const [audioId, setAudioId] = useState(""); const [videoId, setVideoId] = useState("");
  const [muted, setMuted] = useState(false); const [cameraOff, setCameraOff] = useState(false);
  const [level, setLevel] = useState(0);
  const [blurOn, setBlurOn] = useState(() => loadPrefs().on); const [blurLevel, setBlurLevel] = useState<BlurLevel>(() => loadPrefs().level);
  const [effect, setEffect] = useState<BackgroundBlur | null>(null); const [effectState, setEffectState] = useState<EffectState | "off">("off");
  const handedOver = useRef(false);
  const video = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const open = useCallback(async (aId: string, vId: string) => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) { setStream(null); streamRef.current = null; setNote("This browser cannot use a camera or microphone. You can still watch and listen."); return; }
    const audio = aId ? { deviceId: { exact: aId }, echoCancellation: true, noiseSuppression: true } : { echoCancellation: true, noiseSuppression: true };
    const vid = vId ? { deviceId: { exact: vId }, width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } } : { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } };
    let s: MediaStream | null = null, n: string | null = null;
    try { s = await md.getUserMedia({ audio, video: vid }); }
    catch { try { s = await md.getUserMedia({ audio }); n = "Your camera is not available, so you are joining with sound only."; } catch { n = "Your camera and microphone are blocked, so you are joining to watch and listen. Allow them in your browser to speak."; } }
    streamRef.current = s; setStream(s); setNote(n);
    try {
      const all = await md.enumerateDevices();
      setDevices({ audio: all.filter((d) => d.kind === "audioinput"), video: all.filter((d) => d.kind === "videoinput") });
      if (s) { setAudioId(s.getAudioTracks()[0]?.getSettings().deviceId ?? ""); setVideoId(s.getVideoTracks()[0]?.getSettings().deviceId ?? ""); }
    } catch { /* the lists stay empty */ }
  }, []);

  useEffect(() => { void open("", ""); return () => { /* the stream passes on to the call when joining; stopped in onJoin otherwise */ }; }, [open]);
  // the blurred background: made from the camera picture while this screen is open
  useEffect(() => {
    const raw = stream?.getVideoTracks()[0]; if (!blurOn || !raw) { setEffect(null); setEffectState("off"); return; }
    setEffectState("loading"); const e = new BackgroundBlur({ source: raw, level: blurLevel, onState: (st) => setEffectState(st) }); setEffect(e);
    return () => { if (!handedOver.current) e.stop(); };
  }, [blurOn, stream]);        // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { effect?.setLevel(blurLevel); }, [blurLevel, effect]);
  useEffect(() => { savePrefs({ on: blurOn, level: blurLevel }); }, [blurOn, blurLevel]);
  useEffect(() => { const t = effect && effectState !== "unavailable" ? effect.track : null; const shown = t ? new MediaStream([t]) : stream; if (video.current && video.current.srcObject !== shown) video.current.srcObject = shown; }, [stream, effect, effectState]);
  useEffect(() => { for (const t of stream?.getAudioTracks() ?? []) t.enabled = !muted; }, [muted, stream]);
  useEffect(() => { for (const t of stream?.getVideoTracks() ?? []) t.enabled = !cameraOff; }, [cameraOff, stream]);

  // the microphone's level, as a meter
  useEffect(() => {
    const track = stream?.getAudioTracks()[0]; if (!stream || !track) { setLevel(0); return; }
    const AC = window.AudioContext ?? (window as any).webkitAudioContext; if (!AC) return;
    const ctx = new AC(); const an = ctx.createAnalyser(); an.fftSize = 512;
    ctx.createMediaStreamSource(new MediaStream([track])).connect(an);
    const buf = new Uint8Array(an.fftSize); let raf = 0;
    const tick = () => { an.getByteTimeDomainData(buf); setLevel(levelOf(buf)); raf = requestAnimationFrame(tick); };
    tick();
    return () => { cancelAnimationFrame(raf); void ctx.close().catch(() => {}); };
  }, [stream]);

  const hasMic = !!stream?.getAudioTracks().length, hasCam = !!stream?.getVideoTracks().length;
  const [joining, setJoining] = useState(false);
  const join = async () => {
    let out = stream; let blur: PreJoinResult["blur"] = null; let n = note;
    if (effect && stream && blurOn) {
      setJoining(true); const ok = await Promise.race([effect.ready, new Promise<boolean>((r) => setTimeout(() => r(false), 10000))]); setJoining(false);
      if (ok) { handedOver.current = true; blur = { effect, raw: stream.getVideoTracks()[0], level: blurLevel }; out = new MediaStream([...stream.getAudioTracks(), effect.track]); }
      else { effect.stop(); n = "The blurred background could not start, so you are joining with the plain picture. You can try again inside the call."; }
    }
    onJoin({ stream: out, muted: muted || !hasMic, cameraOff: cameraOff || !hasCam, note: n, blur });
  };
  const sel = "w-full rounded bg-slate-800 px-2 py-1.5 text-sm text-white";
  return (
    <div className="grid min-h-screen place-items-center bg-slate-950 p-4 text-white" data-testid="prejoin">
      <div className="grid w-full max-w-3xl gap-6 md:grid-cols-[1.4fr_1fr]">
        <div className="space-y-3">
          <div className="relative aspect-video overflow-hidden rounded-lg bg-slate-900 ring-1 ring-white/10">
            <video ref={video} autoPlay playsInline muted data-testid="prejoin-video" className={`h-full w-full object-cover [transform:scaleX(-1)] ${hasCam && !cameraOff ? "" : "invisible"}`} />
            {(!hasCam || cameraOff) && <div className="absolute inset-0 grid place-items-center text-slate-300">{hasCam ? "Camera off" : "No camera"}</div>}
          </div>
          <div className="flex items-center justify-center gap-3">
            <button type="button" data-testid="prejoin-mic" aria-pressed={muted} aria-label={muted ? "Join unmuted" : "Join muted"} disabled={!hasMic} onClick={() => setMuted((m) => !m)} className={`grid h-11 w-11 place-items-center rounded-full ${muted || !hasMic ? "bg-red-600" : "bg-slate-700"} disabled:opacity-40`}>{muted || !hasMic ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}</button>
            <button type="button" data-testid="prejoin-camera" aria-pressed={cameraOff} aria-label={cameraOff ? "Join with camera on" : "Join with camera off"} disabled={!hasCam} onClick={() => setCameraOff((c) => !c)} className={`grid h-11 w-11 place-items-center rounded-full ${cameraOff || !hasCam ? "bg-red-600" : "bg-slate-700"} disabled:opacity-40`}>{cameraOff || !hasCam ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}</button>
          </div>
          <div className="space-y-1" aria-label="Microphone level">
            <div className="h-2 overflow-hidden rounded bg-slate-800"><div data-testid="prejoin-level" data-level={level.toFixed(2)} className="h-full bg-emerald-400 transition-[width] duration-75" style={{ width: `${Math.round((muted ? 0 : level) * 100)}%` }} /></div>
            <p className="text-xs text-slate-400">{hasMic ? (muted ? "You will join muted." : "Speak to see the meter move.") : "No microphone found."}</p>
          </div>
        </div>
        <div className="space-y-4">
          <h1 className="font-serif text-2xl">{title}</h1>
          {subtitle && <p data-testid="prejoin-when" className="text-sm text-slate-300">{subtitle}</p>}
          {note && <p data-testid="prejoin-note" className="text-sm text-amber-200">{note}</p>}
          <label className="block text-sm"><span className="mb-1 block text-slate-300">Microphone</span>
            <select data-testid="prejoin-mic-select" className={sel} value={audioId} disabled={!devices.audio.length} onChange={(e) => { setAudioId(e.target.value); void open(e.target.value, videoId); }}>{devices.audio.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}</select></label>
          <label className="block text-sm"><span className="mb-1 block text-slate-300">Camera</span>
            <select data-testid="prejoin-camera-select" className={sel} value={videoId} disabled={!devices.video.length} onChange={(e) => { setVideoId(e.target.value); void open(audioId, e.target.value); }}>{devices.video.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}</select></label>
          {hasCam && (
            <div className="space-y-1 text-sm" data-testid="prejoin-blur-box">
              <label className="flex items-center gap-2"><input type="checkbox" data-testid="prejoin-blur" checked={blurOn} onChange={(e) => setBlurOn(e.target.checked)} />Blur my background</label>
              {blurOn && <div className="flex items-center gap-2"><select data-testid="prejoin-blur-level" className={sel} value={blurLevel} onChange={(e) => setBlurLevel(e.target.value as BlurLevel)}>{LEVELS.map((l) => <option key={l} value={l}>{l === "light" ? "Light blur" : "Strong blur"}</option>)}</select></div>}
              {blurOn && <p data-testid="prejoin-blur-state" data-state={effectState} className="text-xs text-slate-400">{effectState === "loading" ? "Getting the blur ready…" : effectState === "unavailable" ? "The blur could not start on this computer." : "The blur is on. This happens on your own computer; the picture is not sent anywhere to make it."}</p>}
            </div>)}
          {error && <p role="alert" data-testid="meeting-error" className="text-red-300">{error}</p>}
          <button data-testid="meeting-join" disabled={busy || joining} onClick={() => void join()} className="w-full rounded bg-indigo-600 px-5 py-2 font-semibold text-white disabled:opacity-50">{busy || joining ? "Joining…" : joinLabel}</button>
        </div>
      </div>
    </div>
  );
}

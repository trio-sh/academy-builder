/** Keyboard shortcuts in a call: M sound, V camera, H raise or lower a hand, F full screen, G switch gallery and speaker views, B blur the background. Never while someone is typing, and never with a modifier held. */
export type Action = "mute" | "camera" | "hand" | "fullscreen" | "view" | "blur";
export const SHORTCUTS: { key: string; action: Action; label: string }[] = [
  { key: "m", action: "mute", label: "Mute or unmute" }, { key: "v", action: "camera", label: "Camera on or off" }, { key: "h", action: "hand", label: "Raise or lower your hand" },
  { key: "f", action: "fullscreen", label: "Full screen" }, { key: "g", action: "view", label: "Gallery or speaker view" }, { key: "b", action: "blur", label: "Blur your background on or off" },
];
export interface KeyLike { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean; target?: { tagName?: string; isContentEditable?: boolean; getAttribute?: (n: string) => string | null } | null }

export function actionFor(e: KeyLike): Action | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null;
  const t = e.target;
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/i.test(t.tagName ?? "") || t.isContentEditable || t.getAttribute?.("contenteditable") === "true")) return null;
  const k = (e.key ?? "").toLowerCase();
  return SHORTCUTS.find((s) => s.key === k)?.action ?? null;
}

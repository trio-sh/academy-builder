/** Small rules the meeting screens and the call itself share. Kept apart from the browser pieces so they are tested as plain code. */
export type MeetingKind = "board" | "mentor_candidate" | "admin_employer";

export const KIND_LABEL: Record<MeetingKind, string> = {
  board: "Board meeting",
  mentor_candidate: "Mentor and candidate",
  admin_employer: "Administration and employers",
};
export const KIND_HELP: Record<MeetingKind, string> = {
  board: "Administrators only.",
  mentor_candidate: "One mentor and one candidate with an active assignment.",
  admin_employer: "An administrator with the employers they invite.",
};

/** which kinds a person may start, by their profile role (the database enforces the same; this only decides what the screen offers) */
export function kindsFor(role: string | null | undefined): MeetingKind[] {
  if (role === "admin") return ["board", "admin_employer"];
  if (role === "mentor" || role === "candidate") return ["mentor_candidate"];
  return [];
}

/** the one of two people who must give way when both start a negotiation at once (the call's "perfect negotiation" rule): decided the same way on both sides */
export const isPolite = (myId: string, peerId: string) => myId > peerId;

export interface PresenceMeta { userId: string; /** a fresh value for each time someone joins, so a person who left and came back is a new connection, not the old one */ sid: string; name: string; muted: boolean; cameraOff: boolean; sharing: boolean; joinedAt: number }

/** the people on the call, from the channel's presence state, without me, newest entry for each person, in the order they joined */
export function peersFromPresence(state: Record<string, unknown[]>, myId: string): PresenceMeta[] {
  const out: PresenceMeta[] = [];
  for (const [key, metas] of Object.entries(state)) {
    if (key === myId || !Array.isArray(metas) || !metas.length) continue;
    const m = metas[metas.length - 1] as Partial<PresenceMeta>;
    if (typeof m?.userId !== "string" || m.userId === myId || m.userId !== key) continue;   // an entry must be under its own person's key
    out.push({ userId: m.userId, sid: typeof m.sid === "string" ? m.sid.slice(0, 40) : "", name: String(m.name ?? "Guest").slice(0, 80), muted: !!m.muted, cameraOff: !!m.cameraOff, sharing: !!m.sharing, joinedAt: Number(m.joinedAt) || 0 });
  }
  return out.sort((a, b) => a.joinedAt - b.joinedAt || a.userId.localeCompare(b.userId));
}

export const displayName = (p: { first_name?: string | null; last_name?: string | null; email?: string | null } | null | undefined) =>
  [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || p?.email?.split("@")[0] || "Guest";

export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

/** the call's address, from where the app is served */
export const meetingLink = (origin: string, id: string) => `${origin.replace(/\/+$/, "")}/meet/${id}`;
export const MEETING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** the words for the database's refusals, so a person is told something they can act on */
export function explain(message: string): string {
  const code = /MEETING_[A-Z_]+/.exec(message)?.[0];
  const words: Record<string, string> = {
    MEETING_INVITEE_NOT_ALLOWED: "One of the people you chose cannot be invited to this kind of meeting.",
    MEETING_NEEDS_SOMEONE_TO_MEET: "Choose at least one person to meet.",
    MEETING_TOO_MANY_PEOPLE: "A meeting can have you and up to five others.",
    MEETING_MENTOR_CANDIDATE_IS_ONE_TO_ONE: "A mentor and candidate meeting is between two people.",
    MEETING_TITLE_INVALID: "Give the meeting a title of up to 120 characters.",
    MEETING_ADMIN_ONLY: "Only an administrator can start this kind of meeting.",
    MEETING_HOST_ONLY: "Only the person who started the meeting can do that.",
    MEETING_END_IT_FIRST: "End the meeting before deleting it.",
    MEETING_NOT_A_MEMBER_OR_ENDED: "You are not in this meeting, or it has ended.",
    MEETING_SIGN_IN_REQUIRED: "Sign in first.",
  };
  return (code && words[code]) || "That did not work. Please try again.";
}

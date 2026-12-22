/** Small rules the meeting screens and the call itself share. Kept apart from the browser pieces so they are tested as plain code. */
export type MeetingKind = "board" | "mentor_candidate" | "admin_employer" | "open";

export const KIND_LABEL: Record<MeetingKind, string> = {
  board: "Board meeting",
  mentor_candidate: "Mentor and candidate",
  admin_employer: "Administration and employers",
  open: "Meeting with guests (link)",
};
export const KIND_HELP: Record<MeetingKind, string> = {
  board: "The board: administrators and the board members they have added.",
  mentor_candidate: "One mentor and one candidate with an active assignment.",
  admin_employer: "An administrator with the employers they invite.",
  open: "Anyone you send the link to can join, without an account. You let each person in from a waiting room.",
};

/** which kinds a person may start, by their profile role (the database enforces the same; this only decides what the screen offers) */
export function kindsFor(role: string | null | undefined, onBoard = false): MeetingKind[] {
  if (role === "admin") return ["board", "admin_employer", "open"];
  const own: MeetingKind[] = role === "mentor" || role === "candidate" ? ["mentor_candidate"] : [];
  return onBoard ? ["board", ...own] : own;            // a board member who is not an administrator starts board meetings and nothing else of the administrator's
}

/** the one of two people who must give way when both start a negotiation at once (the call's "perfect negotiation" rule): decided the same way on both sides */
export const isPolite = (myId: string, peerId: string) => myId > peerId;

export interface PresenceMeta { userId: string; /** a fresh value for each time someone joins, so a person who left and came back is a new connection, not the old one */ sid: string; name: string; muted: boolean; cameraOff: boolean; sharing: boolean; joinedAt: number; /** the breakout room this person is in (1 and up), or null for the main room */ room?: number | null }

/** the people on the call, from the channel's presence state, without me, newest entry for each person, in the order they joined */
export function peersFromPresence(state: Record<string, unknown[]>, myId: string): PresenceMeta[] {
  const out: PresenceMeta[] = [];
  for (const [key, metas] of Object.entries(state)) {
    if (key === myId || !Array.isArray(metas) || !metas.length) continue;
    // a person who left and came back can briefly have two entries: the one that joined last is the live one
    const m = (metas as Partial<PresenceMeta>[]).reduce((best, x) => ((Number(x?.joinedAt) || 0) >= (Number(best?.joinedAt) || 0) ? x : best), metas[0] as Partial<PresenceMeta>);
    if (typeof m?.userId !== "string" || m.userId === myId || m.userId !== key) continue;   // an entry must be under its own person's key
    out.push({ userId: m.userId, sid: typeof m.sid === "string" ? m.sid.slice(0, 40) : "", name: String(m.name ?? "Guest").slice(0, 80), muted: !!m.muted, cameraOff: !!m.cameraOff, sharing: !!m.sharing, joinedAt: Number(m.joinedAt) || 0, room: Number.isInteger(m.room) && Number(m.room) >= 1 && Number(m.room) <= 10 ? Number(m.room) : null });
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
  const code = /(?:MEETING|MINUTES)_[A-Z_]+/.exec(message)?.[0];
  const words: Record<string, string> = {
    MEETING_INVITEE_NOT_ALLOWED: "One of the people you chose cannot be invited to this kind of meeting.",
    MEETING_NEEDS_SOMEONE_TO_MEET: "Choose at least one person to meet.",
    MEETING_LINK_NOT_ALLOWED: "Guest links are only for meetings started as a meeting with guests.",
    MEETING_LINK_INVALID: "This link is not valid any more.",
    MEETING_FULL: "This meeting is full.",
    MEETING_GUEST_RATE: "Too many people have tried to join just now. Try again in a minute.",
    MEETING_TOO_MANY_PEOPLE: "A meeting can have you and up to eleven others.",
    MEETING_MENTOR_CANDIDATE_IS_ONE_TO_ONE: "A mentor and candidate meeting is between two people.",
    MEETING_TITLE_INVALID: "Give the meeting a title of up to 120 characters.",
    MEETING_ADMIN_ONLY: "Only an administrator, or a board member for a board meeting, can start this kind of meeting.",
    MEETING_HOST_ONLY: "Only the person who started the meeting can do that.",
    MEETING_END_IT_FIRST: "End the meeting before deleting it.",
    MEETING_NOT_A_MEMBER_OR_ENDED: "You are not in this meeting, or it has ended.",
    MEETING_SIGN_IN_REQUIRED: "Sign in first.",
    MEETING_NOT_STARTED_YET: "This meeting has not started yet. You can come in from 15 minutes before it starts.",
    MEETING_ENTRY_CLOSED: "This meeting is over, so nobody can come in any more.",
    MEETING_ENTRY_REFUSED: "The host has not let you into this meeting.",
    MEETING_LOCKED: "The host has locked this meeting, so nobody new can come in.",
    MEETING_NOBODY_WAITING: "Nobody is waiting to be let in.",
    MEETING_HOST_CANNOT_REMOVE_SELF: "You started this meeting, so you cannot remove yourself. Leave or end it instead.",
    MEETING_HOST_MUTES_OTHERS: "You can mute other people, not yourself here. Use the microphone button.",
    MEETING_TOO_MANY_OCCURRENCES: "A series can have up to 26 meetings.",
    MEETING_DURATION_INVALID: "A meeting can be 5 minutes to 8 hours long.",
    MEETING_TIMEZONE_INVALID: "That time zone is not recognised.",
    MEETING_RECURRENCE_INVALID: "Check how often the meeting repeats.",
    MEETING_START_IN_THE_PAST: "That time has already passed.",
    MEETING_NOT_ENDED: "This meeting is not ended, so there is nothing to reopen.",
    MEETING_TOO_OLD_TO_REOPEN: "A meeting can only be reopened within a day of ending. Start a new one.",
    MEETING_ALREADY_WRAPPED_UP: "The notes for this meeting have already been made, so it cannot be reopened.",
    MEETING_ALREADY_ENDED: "This meeting has ended, so nobody can be invited to it.",
    MEETING_INVITE_NOT_ALLOWED: "A mentor and candidate meeting is only for the two of you, so it cannot take guests.",
    MEETING_INVITE_LIST_INVALID: "Invite between one and ten people at a time, with names of up to 60 characters.",
    MEETING_INVITE_EMAIL_INVALID: "One of the email addresses is not valid. Check it and try again.",
    MEETING_NOT_A_GUEST: "You are not a guest of this meeting.",
    MINUTES_ADMIN_ONLY: "Only an administrator can change the minutes outline.",
    MINUTES_SCOPE_INVALID: "Choose which kind of meeting the outline is for.",
    MINUTES_SECTIONS_INVALID: "An outline has 2 to 12 headings, each with a different title of up to 60 characters. \"In attendance\" and \"Polls\" are added for you.",
    MEETING_STARTS_OUT_OF_ORDER: "The meeting times must be in order.",
  };
  return (code && words[code]) || "That did not work. Please try again.";
}

/** who is on the call with me: the people in the same room (the main room is a room too). A person whose room is not known yet counts as being in the main room. */
export const sameRoom = (a: number | null | undefined, b: number | null | undefined) => (a ?? null) === (b ?? null);

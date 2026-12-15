/** Breakout-room helpers (pure, so they are tested): splitting people into rooms, the room a person is in, and the time left. */

/** split people over `rooms` rooms as evenly as possible, in the order given (shuffle first for a random split); returns person -> room number (1 and up) */
export function splitEvenly(people: string[], rooms: number): Record<string, number> {
  const out: Record<string, number> = {}; if (rooms < 1) return out;
  people.forEach((p, i) => { out[p] = (i % rooms) + 1; });
  return out;
}
/** a copy of the list in a random order (Fisher-Yates); `rand` is injectable for tests */
export function shuffled<T>(items: T[], rand: () => number = Math.random): T[] {
  const a = [...items]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a;
}
/** the room I am in while the rooms are open: my assignment, or the main room (null). When the rooms are closed everyone is in the main room. A room number that does not exist counts as the main room. */
export function myRoom(open: boolean, names: string[], assignments: Map<string, number | null>, me: string): number | null {
  if (!open) return null; const r = assignments.get(me) ?? null; return r !== null && r >= 1 && r <= names.length ? r : null;
}
/** who is in which room: index 0 is the main room, 1 and up the breakout rooms */
export function roster(names: string[], assignments: Map<string, number | null>, people: string[]): string[][] {
  const rooms: string[][] = Array.from({ length: names.length + 1 }, () => []);
  for (const p of people) { const r = assignments.get(p) ?? null; rooms[r !== null && r >= 1 && r <= names.length ? r : 0].push(p); }
  return rooms;
}
/** "4:05" for the time left, or "" when there is no limit; never below 0:00 */
export function timeLeft(endsAt: number | null, now: number): string {
  if (endsAt === null) return ""; const s = Math.max(0, Math.ceil((endsAt - now) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
/** default names for n rooms */
export const defaultNames = (n: number) => Array.from({ length: n }, (_, i) => `Room ${i + 1}`);

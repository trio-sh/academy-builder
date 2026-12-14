/** Which tiles go where: gallery (everyone the same size), or speaker (one large, the rest in a strip). The large one is the pinned person, else the active speaker, else someone sharing a screen, else the first other person. */
export type View = "gallery" | "speaker";
export interface Tile { id: string; self?: boolean; sharing?: boolean }

export function arrange(tiles: Tile[], opts: { view: View; pinned: string | null; active: string | null }): { main: Tile | null; strip: Tile[] } {
  if (opts.view === "gallery" || tiles.length < 2) return { main: null, strip: tiles };
  const byId = (id: string | null) => (id ? tiles.find((t) => t.id === id) : undefined);
  const main = byId(opts.pinned) ?? tiles.find((t) => t.sharing && !t.self) ?? byId(opts.active) ?? tiles.find((t) => !t.self) ?? tiles[0];
  return { main, strip: tiles.filter((t) => t.id !== main.id) };
}
/** columns for the gallery so tiles stay a good size */
export const galleryColumns = (n: number) => (n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 2 : n <= 9 ? 3 : 4);
export const REACTIONS = ["👍", "👏", "😂", "❤️", "🎉", "😮"] as const;
export type Reaction = (typeof REACTIONS)[number];
export const isReaction = (v: unknown): v is Reaction => typeof v === "string" && (REACTIONS as readonly string[]).includes(v);

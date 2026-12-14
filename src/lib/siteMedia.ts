/**
 * Pictures an administrator uploads for the public pages (the site editor). Checked here before anything is sent, and again by the bucket itself (migration 20270258:
 * picture kinds only, 5 MB, plain flat names, administrators only), so a mislabelled or oversize file is refused with a reason instead of failing quietly.
 */
export const BUCKET = "site-media";
export const MAX_BYTES = 5 * 1024 * 1024;
export const KINDS = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" } as const;
export type Kind = keyof typeof KINDS;
export const ACCEPT = Object.keys(KINDS).join(",");
/** the same shape the bucket accepts */
export const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,120}\.(jpe?g|png|gif|webp)$/i;

const ascii = (b: Uint8Array, from: number, s: string) => [...s].every((ch, i) => b[from + i] === ch.charCodeAt(0));

/** what the file really is, from its first bytes (a name or a declared type can be wrong) */
export function sniff(b: Uint8Array): Kind | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, "PNG") && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 6 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) return "image/gif";
  if (b.length >= 12 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "image/webp";
  return null;
}

/** the first bytes of a file (Blob.arrayBuffer where the browser has it, FileReader where it does not) */
function readBytes(b: Blob): Promise<Uint8Array> {
  if (typeof b.arrayBuffer === "function") return b.arrayBuffer().then((a) => new Uint8Array(a));
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer)); r.onerror = () => reject(r.error); r.readAsArrayBuffer(b); });
}

/** a reason the file cannot be used, or null if it can; also gives the real kind */
export async function checkImageFile(file: Blob & { name?: string }): Promise<{ problem: string | null; kind: Kind | null }> {
  if (file.size === 0) return { problem: "That file is empty.", kind: null };
  if (file.size > MAX_BYTES) return { problem: `That picture is ${(file.size / 1048576).toFixed(1)} MB. The limit is 5 MB.`, kind: null };
  const head = await readBytes(file.slice(0, 16));
  const kind = sniff(head);
  if (!kind) return { problem: "Only JPEG, PNG, GIF and WebP pictures can be uploaded.", kind: null };
  if (file.type && file.type !== kind) return { problem: "That file is not the kind of picture its name says. Save it again as a JPEG, PNG, GIF or WebP.", kind: null };
  return { problem: null, kind };
}

/** a plain, flat, lower-case name that cannot collide with another upload */
export function mediaName(originalName: string, kind: Kind, now: number, rand: string): string {
  const base = originalName.replace(/\.[^.]*$/, "").normalize("NFKD").replace(/[^\x00-\x7f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "") || "picture";
  const tail = now.toString(36) + rand.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6);
  return `${base}-${tail}.${KINDS[kind]}`;
}

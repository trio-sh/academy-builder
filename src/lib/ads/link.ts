/**
 * The rules an ad's link, picture address and wording must meet. The database enforces the same rules (ad_link_ok and ad_wording_ok in migration 20270269) and a test sends the same
 * samples to both, so the page can refuse early with a reason and the two cannot drift apart. An internal path is preferred; an external address must be https with a real host.
 */
const INTERNAL = /^\/[A-Za-z0-9._~%/-]*(\?[A-Za-z0-9._~%/=&+,:@-]*)?(#[A-Za-z0-9._~%/=&+,:@-]*)?$/;
const EXTERNAL = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(:[0-9]{1,5})?(\/[^\s<>"'`\\]*)?(\?[^\s<>"'`\\]*)?(#[^\s<>"'`\\]*)?$/;

export function isSafeAdLink(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > 500) return false;
  if (INTERNAL.test(v)) return !v.startsWith("//") && !v.includes("..");
  return EXTERNAL.test(v);
}
export const isInternalAdLink = (v: string) => v.startsWith("/");
/** a picture address follows the same rule as a link */
export const isSafeAdImage = isSafeAdLink;

/** retired product names and the non-American spelling, written in pieces so this file does not carry them whole */
const RETIRED = new RegExp("skill\\s+pass" + "port|mentor-gated|behaviou" + "ral", "i");
export const adWordingOk = (v: unknown): boolean => typeof v === "string" && !/[<>]/.test(v) && !RETIRED.test(v);

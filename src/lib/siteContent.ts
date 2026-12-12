/**
 * Site content: lets an administrator change the wording, images, links and visible sections of the public pages without a developer.
 *
 * The page ships with its own wording. A published change replaces one piece of it, identified by what it originally was (its wording, image address, link address) or, for a section,
 * by its place on the page and its heading. Nothing here edits the page code, so a change can always be taken off and the page is back as built. The database holds the changes
 * (supabase/migrations/20270257000000_site_content.sql); this file reads them onto the page.
 *
 * Identical wording on one page changes together (one key). Text is always set as text, never as markup; links and image addresses are checked again here as well as in the database.
 */
export type Kind = "text" | "image" | "link" | "hide";

export interface Change { page_path: string; content_key: string; kind: Kind; original: string; value: string; revert?: boolean }
export type Changes = Map<string, Change>;

export const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** 64 bits from two 32 bit FNV-1a passes, lower-case base 36: short, stable and safe in a key */
export function hash(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
    b ^= b >>> 13;
  }
  return a.toString(36) + b.toString(36);
}

export const textKey = (original: string) => `t:${hash(norm(original))}`;
export const imageKey = (src: string) => `i:${hash(src)}`;
export const linkKey = (href: string) => `l:${hash(href)}`;
export const sectionKey = (index: number, label: string) => `s:${index}:${hash(norm(label))}`;

export const isSafeLink = (v: string) => /^(https:\/\/|http:\/\/|mailto:|tel:|\/|#)/i.test(v);
export const isSafeImage = (v: string) => /^(https:\/\/|\/)/i.test(v);

/** wording the house rules refuse; the database refuses the same (site_content_check) */
export const wordingProblem = (v: string): string | null =>
  /skill\s+passport|mentor-gated|behavioural/i.test(v) ? "That wording is not allowed here: it uses a retired product name or phrase, or the non-American spelling of Behavioral." : null;

export function checkValue(kind: Kind, value: string): string | null {
  if (value.length > 4000) return "That is too long.";
  if (kind === "text") return wordingProblem(value);
  if (kind === "link" && !isSafeLink(value)) return "A link must start with https://, http://, mailto:, tel:, / or #.";
  if (kind === "image" && !isSafeImage(value)) return "An image address must start with https:// or /.";
  return null;
}

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "TITLE", "CODE", "PRE"]);
const hasLetter = (s: string) => /\p{L}/u.test(s);

export const isEditorUi = (el: Element | null) => !!el?.closest("[data-cms-ignore]");

/** whether a text node is page wording an administrator may change */
export function isEditableText(n: Text): boolean {
  const p = n.parentElement;
  if (!p || SKIP_TAGS.has(p.tagName) || p.closest("svg") || isEditorUi(p)) return false;
  if (p.closest("[contenteditable='true']")) return false;
  return hasLetter(n.nodeValue ?? "");
}

// --- remembered originals -------------------------------------------------------------------------------------------------------
// A node's own wording is remembered the first time it is seen. If the page code later changes the node (the app re-rendered), the new value is the new original.
const textState = new WeakMap<Text, { orig: string; shown: string }>();

/** the wording the page itself put in this node (before any published change) */
export function originalText(n: Text): string {
  const st = textState.get(n);
  const cur = n.nodeValue ?? "";
  return st && cur === st.shown ? st.orig : cur;
}

function attrOriginal(el: Element, attr: "src" | "href"): string | null {
  const o = `data-cms-orig-${attr}`, s = `data-cms-shown-${attr}`;
  const cur = el.getAttribute(attr);
  if (cur === null) return null;
  const shown = el.getAttribute(s);
  return shown !== null && cur === shown && el.hasAttribute(o) ? el.getAttribute(o) : cur;
}
export const originalAttr = attrOriginal;

/** top-level sections of the page, in order, with a stable label (the heading the section first showed) */
export function sectionsOf(root: ParentNode): { el: HTMLElement; index: number; label: string }[] {
  const all = [...root.querySelectorAll<HTMLElement>("section")].filter((s) => !s.parentElement?.closest("section") && !isEditorUi(s));
  return all.map((el, index) => {
    if (!el.dataset.cmsLabel) {
      const h = el.querySelector("h1,h2,h3,h4");
      el.dataset.cmsLabel = norm((h?.textContent ?? el.textContent ?? "").slice(0, 80)) || `section-${index}`;
    }
    return { el, index, label: el.dataset.cmsLabel };
  });
}
export const sectionKeyOf = (s: { index: number; label: string }) => sectionKey(s.index, s.label);

const STYLE_ID = "cms-style";
export function ensureStyle(doc: Document) {
  if (doc.getElementById(STYLE_ID)) return;
  const st = doc.createElement("style"); st.id = STYLE_ID;
  st.textContent = `[data-cms-hidden="true"]{display:none!important}[data-cms-hidden="preview"]{opacity:.35;outline:2px dashed #f59e0b;outline-offset:-2px}[data-cms-hover]{outline:2px solid #6366f1!important;outline-offset:2px;cursor:pointer}`;
  doc.head.appendChild(st);
}

export interface ApplyOptions { /** an administrator editing: hidden sections stay visible, dimmed, so they can be shown again */ showHidden?: boolean }

/** puts every change onto the page, and takes off any that no longer apply. Safe to run again and again. */
export function applyChanges(root: ParentNode, changes: Changes, opts: ApplyOptions = {}): void {
  const doc = (root as Node).ownerDocument ?? (root as Document);
  ensureStyle(doc);

  // text
  const walker = doc.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  for (const n of nodes) {
    if (!isEditableText(n)) continue;
    const orig = originalText(n);
    const ch = changes.get(textKey(orig));
    let shown = orig;
    if (ch && ch.kind === "text" && !checkValue("text", ch.value)) {
      const lead = orig.match(/^\s*/)![0], trail = orig.match(/\s*$/)![0];
      shown = lead + ch.value + trail;
    }
    if (n.nodeValue !== shown) n.nodeValue = shown;
    textState.set(n, { orig, shown });
  }

  // images and links
  for (const [tag, attr, keyOf, ok, kind] of [["img", "src", imageKey, isSafeImage, "image"], ["a", "href", linkKey, isSafeLink, "link"]] as const) {
    for (const el of root.querySelectorAll<HTMLElement>(`${tag}[${attr}]`)) {
      if (isEditorUi(el)) continue;
      const orig = attrOriginal(el, attr)!;
      const ch = changes.get(keyOf(orig));
      const next = ch && ch.kind === kind && ok(ch.value) ? ch.value : orig;
      el.setAttribute(`data-cms-orig-${attr}`, orig);
      if (el.getAttribute(attr) !== next) el.setAttribute(attr, next);
      el.setAttribute(`data-cms-shown-${attr}`, next);
      if (attr === "src") { if (next !== orig) el.removeAttribute("srcset"); }
    }
  }

  // sections
  for (const s of sectionsOf(root)) {
    const hidden = changes.get(sectionKeyOf(s))?.kind === "hide";
    if (hidden) s.el.setAttribute("data-cms-hidden", opts.showHidden ? "preview" : "true");
    else s.el.removeAttribute("data-cms-hidden");
  }
}

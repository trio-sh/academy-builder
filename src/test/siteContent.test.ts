// @vitest-environment jsdom
/**
 * Site content engine: published changes replace one piece of a page's own wording, address or section; the page's original is always recoverable; nothing a change says can run as code.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { applyChanges, textKey, imageKey, linkKey, sectionKey, sectionsOf, sectionKeyOf, originalText, checkValue, hash, type Change, type Changes } from "@/lib/siteContent";

const ch = (key: string, kind: Change["kind"], original: string, value: string): [string, Change] => [key, { page_path: "/", content_key: key, kind, original, value }];
const changes = (...c: [string, Change][]): Changes => new Map(c);
const html = () => `
  <main>
    <section><h1>Welcome to the academy</h1><p>A dated record of conduct.  <em>Keep it.</em></p><a href="/get-started">Start now</a></section>
    <section><h2>Second block</h2><img src="/video/hero.jpg" srcset="/video/hero.jpg 1x" alt="hero"><script>var hidden = "Not page wording";</script></section>
    <section><h2>Third block</h2><p>Last words here.</p></section>
  </main>`;
let root: HTMLElement;
beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = html(); root = document.body; });
const text = (sel: string) => root.querySelector(sel)!.textContent;

describe("keys", () => {
  it("are stable, short and shaped for the database", () => {
    expect(hash("abc")).toBe(hash("abc"));
    expect(hash("abc")).not.toBe(hash("abd"));
    for (const k of [textKey("Hello  world"), imageKey("/a.png"), linkKey("/x"), sectionKey(2, "Third block")]) expect(k).toMatch(/^[tils]:[a-z0-9:_-]{1,80}$/);
  });
  it("ignore the spacing around wording", () => { expect(textKey("  A   dated record ")).toBe(textKey("A dated record")); });
});

describe("text", () => {
  it("replaces one piece of wording and keeps the spaces around it", () => {
    applyChanges(root, changes(ch(textKey("Welcome to the academy"), "text", "Welcome to the academy", "Welcome, explorers")));
    expect(text("h1")).toBe("Welcome, explorers");
    expect(text("section:nth-of-type(3) p")).toBe("Last words here.");
    expect(root.querySelector("p")!.firstChild!.nodeValue).toBe("A dated record of conduct.  ");
  });
  it("never treats a change as markup", () => {
    applyChanges(root, changes(ch(textKey("Welcome to the academy"), "text", "x", "<img src=x onerror=alert(1)><b>bold</b>")));
    expect(root.querySelector("h1")!.children.length).toBe(0);
    expect(text("h1")).toBe("<img src=x onerror=alert(1)><b>bold</b>");
  });
  it("leaves scripts, and anything that is not wording, alone", () => {
    applyChanges(root, changes(ch(textKey("var hidden = \"Not page wording\";"), "text", "x", "changed")));
    expect(text("script")).toContain("Not page wording");
  });
  it("takes a change off when it is withdrawn, back to the page's own wording", () => {
    const c = changes(ch(textKey("Welcome to the academy"), "text", "Welcome to the academy", "Changed"));
    applyChanges(root, c); expect(text("h1")).toBe("Changed");
    applyChanges(root, changes()); expect(text("h1")).toBe("Welcome to the academy");
  });
  it("is safe to run again and again", () => {
    const c = changes(ch(textKey("Welcome to the academy"), "text", "x", "Changed"));
    for (let i = 0; i < 4; i++) applyChanges(root, c);
    expect(text("h1")).toBe("Changed");
    expect(originalText(root.querySelector("h1")!.firstChild as Text)).toBe("Welcome to the academy");
  });
  it("treats wording the page changes for itself afterwards as the new original", () => {
    const c = changes(ch(textKey("Welcome to the academy"), "text", "x", "Changed"), ch(textKey("Fresh from the app"), "text", "x", "Fresh and changed"));
    applyChanges(root, c);
    (root.querySelector("h1")!.firstChild as Text).nodeValue = "Fresh from the app";      // the app re-rendered
    applyChanges(root, c);
    expect(text("h1")).toBe("Fresh and changed");
    applyChanges(root, changes());
    expect(text("h1")).toBe("Fresh from the app");
  });
  it("refuses wording the house rules refuse, even if one reached the browser", () => {
    applyChanges(root, changes(ch(textKey("Welcome to the academy"), "text", "x", "Earn your Skill Passport")));
    expect(text("h1")).toBe("Welcome to the academy");
  });
  it("does not touch numbers or symbols that carry no wording", () => {
    document.body.innerHTML = "<main><section><h2>Count</h2><span>2026</span></section></main>"; root = document.body;
    applyChanges(root, changes(ch(textKey("2026"), "text", "x", "1999")));
    expect(text("span")).toBe("2026");
  });
});

describe("images and links", () => {
  it("swaps an image address and drops the old responsive list, and restores both", () => {
    const c = changes(ch(imageKey("/video/hero.jpg"), "image", "/video/hero.jpg", "https://example.org/new.jpg"));
    applyChanges(root, c);
    const img = root.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("https://example.org/new.jpg");
    expect(img.hasAttribute("srcset")).toBe(false);
    applyChanges(root, changes());
    expect(img.getAttribute("src")).toBe("/video/hero.jpg");
  });
  it("retargets a link and restores it", () => {
    const c = changes(ch(linkKey("/get-started"), "link", "/get-started", "mailto:hello@the3rdacademy.com?subject=Pilot"));
    applyChanges(root, c);
    expect(root.querySelector("a")!.getAttribute("href")).toBe("mailto:hello@the3rdacademy.com?subject=Pilot");
    applyChanges(root, changes());
    expect(root.querySelector("a")!.getAttribute("href")).toBe("/get-started");
  });
  it("never applies an unsafe address", () => {
    applyChanges(root, changes(ch(linkKey("/get-started"), "link", "x", "javascript:alert(1)"), ch(imageKey("/video/hero.jpg"), "image", "x", "data:image/png;base64,AAAA")));
    expect(root.querySelector("a")!.getAttribute("href")).toBe("/get-started");
    expect(root.querySelector("img")!.getAttribute("src")).toBe("/video/hero.jpg");
  });
  it("a changed text link keeps its own wording unless that is changed too", () => {
    applyChanges(root, changes(ch(linkKey("/get-started"), "link", "x", "/join")));
    expect(text("a")).toBe("Start now");
  });
});

describe("sections", () => {
  it("hides a section for visitors, and shows it dimmed to the administrator editing", () => {
    const third = sectionsOf(root)[2];
    const c = changes(ch(sectionKeyOf(third), "hide", "Third block", "hidden"));
    applyChanges(root, c);
    expect(root.querySelectorAll("section")[2].getAttribute("data-cms-hidden")).toBe("true");
    expect(document.getElementById("cms-style")!.textContent).toContain("display:none");
    applyChanges(root, c, { showHidden: true });
    expect(root.querySelectorAll("section")[2].getAttribute("data-cms-hidden")).toBe("preview");
    applyChanges(root, changes());
    expect(root.querySelectorAll("section")[2].hasAttribute("data-cms-hidden")).toBe(false);
  });
  it("names a section by its place and its first heading, so another section is not hidden by mistake", () => {
    const secs = sectionsOf(root);
    expect(secs.map((s) => s.label)).toEqual(["Welcome to the academy", "Second block", "Third block"]);
    applyChanges(root, changes(ch(sectionKeyOf(secs[1]), "hide", "x", "hidden")));
    expect([...root.querySelectorAll("section")].map((s) => s.getAttribute("data-cms-hidden"))).toEqual([null, "true", null]);
  });
  it("keeps a section's name when its heading is changed", () => {
    const before = sectionKeyOf(sectionsOf(root)[0]);
    applyChanges(root, changes(ch(textKey("Welcome to the academy"), "text", "x", "Something else entirely")));
    expect(sectionKeyOf(sectionsOf(root)[0])).toBe(before);
  });
});

describe("the editor's own screens are never page wording", () => {
  it("skips anything inside the editor", () => {
    document.body.insertAdjacentHTML("beforeend", `<div data-cms-ignore><p>Edit this page</p><img src="/x.png"><a href="/y">Done</a></div>`);
    applyChanges(root, changes(ch(textKey("Edit this page"), "text", "x", "Hijacked"), ch(imageKey("/x.png"), "image", "x", "https://e.org/a.png"), ch(linkKey("/y"), "link", "x", "/z")));
    const ui = root.querySelector("[data-cms-ignore]")!;
    expect(ui.querySelector("p")!.textContent).toBe("Edit this page");
    expect(ui.querySelector("img")!.getAttribute("src")).toBe("/x.png");
    expect(ui.querySelector("a")!.getAttribute("href")).toBe("/y");
  });
});

describe("checkValue", () => {
  it("says what is wrong in words an administrator can act on", () => {
    expect(checkValue("text", "A Behavioural report")).toMatch(/Behavioral/);
    expect(checkValue("text", "Earn your Skill Passport")).toMatch(/not allowed/);
    expect(checkValue("link", "javascript:alert(1)")).toMatch(/must start with/);
    expect(checkValue("image", "http://insecure.example/a.png")).toMatch(/https:\/\//);
    expect(checkValue("text", "x".repeat(4001))).toMatch(/too long/);
    expect(checkValue("text", "A Behavioral Evidence Report and workplace-pressure moments, résumé")).toBeNull();
    expect(checkValue("link", "/get-started")).toBeNull();
  });
});

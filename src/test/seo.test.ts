// @vitest-environment jsdom
/**
 * What search engines and link previews are told about the site: the first page's own text (index.html), the per-page table (src/lib/seo.ts), the sitemap, robots and the share image.
 * Written because the site was still announcing "Skill Passport" and "mentor-gated behavioral validation", and every page carried the same title.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PAGES, SITE, metaFor, applyMeta } from "@/lib/seo";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
const html = read("index.html");
const attr = (s: string, re: RegExp) => s.match(re)?.[1];

describe("index.html, the text a search engine reads before running any script", () => {
  it("no longer announces the retired product or its old description", () => {
    for (const old of [/skill passport/i, /mentor-gated/i, /behavioral validation/i, /earn your/i]) expect(html).not.toMatch(old);
    expect(read("public/site.webmanifest")).not.toMatch(/mentor-gated|behavioral validation/i);
  });
  it("says what the site says: a dated record of conduct across workplace-pressure moments", () => {
    expect(attr(html, /<meta name="description" content="([^"]+)"/)).toContain("workplace-pressure moments");
    expect(attr(html, /<title>([^<]+)<\/title>/)).toContain("A dated record of workplace conduct");
  });
  it("has a canonical address and absolute addresses for the share image", () => {
    expect(attr(html, /<link rel="canonical" href="([^"]+)"/)).toBe(SITE);
    expect(attr(html, /property="og:image" content="([^"]+)"/)).toBe(`${SITE}/og-image.png`);
    expect(attr(html, /name="twitter:image" content="([^"]+)"/)).toBe(`${SITE}/og-image.png`);
    expect(attr(html, /property="og:url" content="([^"]+)"/)).toBe(SITE);
  });
  it("describes the organization for search engines, in valid JSON", () => {
    const ld = JSON.parse(attr(html, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/)!);
    expect(ld["@type"]).toBe("Organization");
    expect(ld.url).toBe(SITE);
    expect(JSON.stringify(ld)).not.toMatch(/passport|mentor-gated/i);
  });
});

describe("sitemap and robots", () => {
  const indexable = Object.keys(PAGES);
  const sitemap = [...read("public/sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  it("lists exactly the indexable pages in the table", () => {
    expect(sitemap.sort()).toEqual(indexable.map((p) => (p === "/" ? SITE : `${SITE}${p}`)).sort());
  });
  it("lists only addresses the app really serves", () => {
    const app = read("src/App.tsx");
    for (const p of indexable) if (p !== "/" && p !== "/blog") expect(app, p).toContain(`path="${p}"`);
    expect(app).toContain('path="/blog"');
  });
  it("points crawlers at the sitemap and keeps private areas out", () => {
    const robots = read("public/robots.txt");
    expect(robots).toContain(`Sitemap: ${SITE}/sitemap.xml`);
    for (const d of ["/dashboard/", "/auth/", "/print/"]) expect(robots).toContain(`Disallow: ${d}`);
  });
  it("share image is the size the tags declare", () => {
    const png = readFileSync(resolve(process.cwd(), "public/og-image.png"));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(read("public/og-image.svg")).not.toMatch(/LIVE|Aug 22/);
  });
});

describe("per-page title, description and canonical", () => {
  beforeEach(() => { document.head.innerHTML = ""; document.title = ""; });
  const tag = (s: string) => document.head.querySelector(s);

  it("every public page has its own title and description", () => {
    const titles = Object.values(PAGES).map((p) => p.title);
    expect(new Set(titles).size).toBe(titles.length);
    const descs = Object.values(PAGES).map((p) => p.description);
    expect(new Set(descs).size).toBe(descs.length);
    for (const d of descs) { expect(d.length).toBeLessThanOrEqual(175); expect(d).not.toMatch(/passport|mentor-gated|score/i); }
  });
  it("applies a page's meta and marks it indexable", () => {
    applyMeta("/employers");
    expect(document.title).toBe(PAGES["/employers"].title);
    expect(tag('meta[name="description"]')?.getAttribute("content")).toBe(PAGES["/employers"].description);
    expect(tag('link[rel="canonical"]')?.getAttribute("href")).toBe(`${SITE}/employers`);
    expect(tag('meta[property="og:url"]')?.getAttribute("content")).toBe(`${SITE}/employers`);
    expect(tag('meta[name="robots"]')?.getAttribute("content")).toBe("index, follow");
  });
  it("a trailing slash does not make a second page", () => {
    expect(metaFor("/about/").path).toBe("/about");
  });
  it("blog posts are indexed under the blog's wording", () => {
    expect(metaFor("/blog/some-post").index).toBe(true);
  });
  it("private screens and unknown addresses are kept out of search and point at the home page", () => {
    for (const p of ["/dashboard/admin/adverts", "/login", "/verify/ber/123", "/print/ber/9", "/auth/callback", "/no-such-page"]) {
      applyMeta(p);
      expect(tag('meta[name="robots"]')?.getAttribute("content"), p).toBe("noindex, nofollow");
      expect(tag('link[rel="canonical"]')?.getAttribute("href"), p).toBe(SITE);
    }
  });
  it("moving between pages replaces the tags instead of stacking them", () => {
    applyMeta("/platform"); applyMeta("/schools"); applyMeta("/dashboard/admin");
    expect(document.head.querySelectorAll('meta[name="description"]').length).toBe(1);
    expect(document.head.querySelectorAll('link[rel="canonical"]').length).toBe(1);
    expect(document.head.querySelectorAll('meta[name="robots"]').length).toBe(1);
  });
});

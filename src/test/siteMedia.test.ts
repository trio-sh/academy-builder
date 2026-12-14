// @vitest-environment jsdom
/** Pictures an administrator uploads: only real pictures, within the size limit, with a plain name that matches what the bucket accepts. */
import { describe, it, expect } from "vitest";
import { sniff, checkImageFile, mediaName, NAME_RE, MAX_BYTES, KINDS } from "@/lib/siteMedia";

const bytes = (...b: number[]) => new Uint8Array(b);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const JPG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46);
const GIF = new TextEncoder().encode("GIF89a\x01\x00\x01\x00");
const WEBP = new TextEncoder().encode("RIFF\x24\x00\x00\x00WEBPVP8 ");
const file = (data: Uint8Array | string, type: string, name = "a.png") => new File([data as BlobPart], name, { type });

describe("sniff: what a file really is", () => {
  it("knows the four kinds by their first bytes", () => {
    expect(sniff(PNG)).toBe("image/png"); expect(sniff(JPG)).toBe("image/jpeg"); expect(sniff(GIF)).toBe("image/gif"); expect(sniff(WEBP)).toBe("image/webp");
  });
  it("refuses everything else, including vector files and pages", () => {
    for (const s of ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', "<html><script>alert(1)</script></html>", "MZ\x90\x00", "RIFF....WAVE", "%PDF-1.7"]) expect(sniff(new TextEncoder().encode(s)), s).toBeNull();
    expect(sniff(bytes())).toBeNull();
    expect(sniff(bytes(0x89, 0x50))).toBeNull();
  });
});

describe("checkImageFile", () => {
  it("accepts a real picture", async () => {
    for (const [d, t] of [[PNG, "image/png"], [JPG, "image/jpeg"], [GIF, "image/gif"], [WEBP, "image/webp"]] as const) expect(await checkImageFile(file(d, t))).toEqual({ problem: null, kind: t });
  });
  it("accepts a picture whose type the browser did not report", async () => {
    expect((await checkImageFile(file(PNG, ""))).kind).toBe("image/png");
  });
  it("refuses a file that is not a picture, whatever it says it is", async () => {
    expect((await checkImageFile(file('<svg onload="alert(1)"/>', "image/png", "evil.png"))).problem).toMatch(/Only JPEG, PNG, GIF and WebP/);
    expect((await checkImageFile(file("<html></html>", "text/html", "page.html"))).problem).toMatch(/Only JPEG/);
  });
  it("refuses a picture mislabelled as another kind", async () => {
    expect((await checkImageFile(file(PNG, "image/jpeg"))).problem).toMatch(/not the kind of picture/);
  });
  it("refuses an empty file and one over 5 MB, saying so", async () => {
    expect((await checkImageFile(file(new Uint8Array(0), "image/png"))).problem).toMatch(/empty/);
    const big = new Uint8Array(MAX_BYTES + 1); big.set(PNG);
    expect((await checkImageFile(file(big, "image/png"))).problem).toMatch(/5 MB/);
    const ok = new Uint8Array(MAX_BYTES); ok.set(PNG);
    expect((await checkImageFile(file(ok, "image/png"))).problem).toBeNull();
  });
});

describe("mediaName", () => {
  it("is plain, flat and what the bucket accepts, whatever the file was called", () => {
    for (const orig of ["Our Team Photo.PNG", "../../etc/passwd.png", "résumé-photo.jpeg", "日本語.png", "   .png", "a".repeat(300) + ".png", "weird$$name!!.webp", "folder/sub/pic.gif", ".hidden", ""]) {
      const n = mediaName(orig, "image/png", 1760000000000, "ab12cd");
      expect(NAME_RE.test(n), `${orig} -> ${n}`).toBe(true);
      expect(n).not.toMatch(/[/\\ ]/); expect(n.length).toBeLessThanOrEqual(120);
    }
  });
  it("uses the real kind for the extension, not the name's", () => { expect(mediaName("photo.png", "image/jpeg", 1, "x")).toMatch(/\.jpg$/); expect(KINDS["image/webp"]).toBe("webp"); });
  it("keeps something readable of the original name, and differs for the same name uploaded twice", () => {
    expect(mediaName("Our Team Photo.png", "image/png", 1760000000000, "ab12cd")).toMatch(/^our-team-photo-/);
    expect(mediaName("a.png", "image/png", 1, "aaaaaa")).not.toBe(mediaName("a.png", "image/png", 2, "aaaaaa"));
    expect(mediaName("a.png", "image/png", 1, "aaaaaa")).not.toBe(mediaName("a.png", "image/png", 1, "bbbbbb"));
  });
});

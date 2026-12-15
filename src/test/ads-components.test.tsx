/**
 * The ads on a page: the card (links that are safe, the picture, the label), the reserved space (fixed height, rotation, nothing when there is nothing), and the pop-up (timing, closing by itself
 * and by hand, Escape, once a visit, never on a page that is not on the list, never while someone types or a form is on the page, no focus taken). Fake timers; the database is replaced.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const counted: [string, string, string][] = [];
vi.mock("@/lib/ads/service", async () => {
  const real = await vi.importActual<typeof import("@/lib/ads/service")>("@/lib/ads/service");
  return { ...real, countAd: (id: string, kind: string, place: string) => { counted.push([id, kind, place]); }, loadAds: vi.fn(async () => []) };
});
import { AdCard } from "@/components/ads/AdCard";
import { AdSlot, RouteAdSlot } from "@/components/ads/AdSlot";
import { AdPopup, POPUP_DELAY_MS, POPUP_STAY_MS, TYPING_QUIET_MS } from "@/components/ads/AdPopup";
import { resetRuntime, setAds, setRuntime, startRuntime } from "@/components/ads/runtime";
import type { AdRecord } from "@/lib/ads/select";
import { readRecent, FREQ_KEY, LIST_KEY, POPUP_KEY, RECENT_KEY, deviceStore, visitStore } from "@/lib/ads/frequency";

let n = 0;
const ad = (o: Partial<AdRecord> = {}): AdRecord => ({ ad_id: `ad-${++n}`, headline: `Headline ${n}`, line: "A short line.", button_label: "Go and see", link: "/employers", image_url: null, image_alt: null, audience: "both", topics: [], placements: [], format: "both", priority: 50, status: "active", starts_at: null, ends_at: null, max_impressions: null, views: 0, clicks: 0, ...o });
const mount = (ui: React.ReactElement, path = "/") => render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>);
const ready = (ads: AdRecord[], viewer: "candidate" | "employer" | "visitor" = "visitor") => act(() => { startRuntime(); setRuntime({ viewer }); setAds(ads); });
const reduced = (on: boolean) => { (window as any).matchMedia = (q: string) => ({ matches: on && /reduce/.test(q), media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } }); };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2027-03-10T12:00:00Z")); counted.length = 0; window.sessionStorage.clear(); window.localStorage.clear(); for (const k of [FREQ_KEY, LIST_KEY, POPUP_KEY, RECENT_KEY]) { visitStore.remove(k); deviceStore.remove(k); } reduced(false); });
afterEach(() => { vi.restoreAllMocks(); cleanup(); act(() => resetRuntime()); vi.useRealTimers(); });

describe("the card", () => {
  it("shows whose it is, a headline, one line and a button", () => {
    mount(<AdCard ad={ad({ headline: "Probation Blueprint", line: "A free course." })} />);
    expect(screen.getByText("From The 3rd Academy")).toBeTruthy(); expect(screen.getByTestId("ad-headline").textContent).toBe("Probation Blueprint"); expect(screen.getByTestId("ad-line").textContent).toBe("A free course."); expect(screen.getByTestId("ad-button").textContent).toBe("Go and see");
  });
  it("an internal link stays in the site: no new tab", () => {
    mount(<AdCard ad={ad({ link: "/employers?x=1#top" })} />); const a = screen.getByTestId("ad-button") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe("/employers?x=1#top"); expect(a.getAttribute("target")).toBeNull();
  });
  it("an https link opens in a new tab with rel noopener noreferrer", () => {
    mount(<AdCard ad={ad({ link: "https://example.com/offer" })} />); const a = screen.getByTestId("ad-button") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe("https://example.com/offer"); expect(a.getAttribute("target")).toBe("_blank"); expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  });
  it("a link that is not safe gives no button at all, whatever it says", () => {
    for (const link of ["javascript:alert(1)", "data:text/html,x", "http://example.com", "//evil.example.com", "mailto:a@b.co", ""]) {
      const { unmount } = mount(<AdCard ad={ad({ link })} />); expect(screen.queryByTestId("ad-button"), link).toBeNull(); expect(document.querySelector("a[href^='javascript']")).toBeNull(); unmount();
    }
  });
  it("a picture has a size and a description; one without a description, or an unsafe address, is not shown; one that fails to load goes", () => {
    const { unmount } = mount(<AdCard ad={ad({ image_url: "https://example.com/a.png", image_alt: "A small picture" })} />);
    const img = document.querySelector("img")!; expect([img.getAttribute("width"), img.getAttribute("height"), img.getAttribute("alt")]).toEqual(["56", "56", "A small picture"]); expect(img.getAttribute("loading")).toBe("lazy");
    fireEvent.error(img); expect(document.querySelector("img")).toBeNull(); unmount();
    mount(<AdCard ad={ad({ image_url: "https://example.com/a.png", image_alt: "" })} />); expect(document.querySelector("img")).toBeNull(); cleanup();
    mount(<AdCard ad={ad({ image_url: "javascript:alert(1)", image_alt: "x" })} />); expect(document.querySelector("img")).toBeNull();
  });
  it("the close button is there only when it is given something to do", () => {
    const close = vi.fn(); const { unmount } = mount(<AdCard ad={ad()} />); expect(screen.queryByTestId("ad-close")).toBeNull(); unmount();
    mount(<AdCard ad={ad()} onClose={close} />); fireEvent.click(screen.getByLabelText("Close this message")); expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("the reserved space", () => {
  it("shows nothing where no ads runtime is running", () => {
    const { container } = mount(<AdSlot placement="home-end" />); expect(container.innerHTML).toBe("");
  });
  it("holds its space (empty, hidden from assistive technology) while the list loads, then shows the ad in the same box", () => {
    const a = ad({ headline: "The ad" });
    mount(<AdSlot placement="home-end" />); act(() => { startRuntime(); });
    const box = screen.getByTestId("ad-slot-home-end"); expect(box.className).toContain("t3a-ad-slot"); expect(box.getAttribute("data-state")).toBe("loading"); expect(box.getAttribute("aria-hidden")).toBe("true"); expect(box.textContent).toBe("");
    ready([a]);
    const after = screen.getByTestId("ad-slot-home-end"); expect(after).toBe(box); expect(after.className).toBe(box.className); expect(after.getAttribute("data-state")).toBe("ad"); expect(screen.getByTestId("ad-headline").textContent).toBe("The ad");
  });
  it("the space has a fixed height set in the page's style, not by what it holds", () => {
    const css = require("node:fs").readFileSync("src/components/ads/ads.css", "utf8") as string;
    expect(css).toMatch(/\.t3a-ad-slot\s*\{[^}]*height:\s*184px/); expect(css).toMatch(/min-width:\s*640px\)\s*\{\s*\.t3a-ad-slot\s*\{\s*height:\s*132px/); expect(css).not.toMatch(/\.t3a-ad-slot\s*\{[^}]*(min-|max-)height/);
  });
  it("closes up when the list has loaded and nothing suits", () => {
    mount(<AdSlot placement="home-end" />); ready([]); expect(screen.queryByTestId("ad-slot-home-end")).toBeNull();
    cleanup(); act(() => resetRuntime()); mount(<AdSlot placement="home-end" />); ready([ad({ format: "popup" }), ad({ status: "paused" })]); expect(screen.queryByTestId("ad-slot-home-end")).toBeNull();
  });
  it("counts one view when the ad is shown, and a click when it is clicked, each for the place", () => {
    const a = ad({ ad_id: "only" }); mount(<AdSlot placement="home-end" />); ready([a]);
    expect(counted).toEqual([["only", "impression", "home-end"]]);
    fireEvent.click(screen.getByTestId("ad-button")); expect(counted).toEqual([["only", "impression", "home-end"], ["only", "click", "home-end"]]);
  });
  it("counts the view only once the ad has been on screen for a moment, where the browser can tell", () => {
    let cb!: (e: any[]) => void; const disconnect = vi.fn();
    (window as any).IntersectionObserver = class { constructor(f: any) { cb = f; } observe() {} disconnect = disconnect; unobserve() {} };
    try {
      mount(<AdSlot placement="home-end" />); ready([ad({ ad_id: "seen" })]); expect(counted).toEqual([]);
      act(() => cb([{ isIntersecting: true, intersectionRatio: 0.6 }])); act(() => { vi.advanceTimersByTime(300); }); expect(counted).toEqual([]);
      act(() => cb([{ isIntersecting: false, intersectionRatio: 0 }])); act(() => { vi.advanceTimersByTime(900); }); expect(counted).toEqual([]);          // scrolled away: not counted
      act(() => cb([{ isIntersecting: true, intersectionRatio: 0.9 }])); act(() => { vi.advanceTimersByTime(700); }); expect(counted).toEqual([["seen", "impression", "home-end"]]);
    } finally { delete (window as any).IntersectionObserver; }
  });
  it("an ad put on the page is remembered for the rotation even when it was never scrolled into view, and is then not counted as a view", () => {
    (window as any).IntersectionObserver = class { constructor() {} observe() {} disconnect() {} unobserve() {} };
    try {
      mount(<AdSlot placement="home-end" rotateMs={0} />); ready([ad({ ad_id: "below" })]);
      expect(readRecent(visitStore)).toEqual(["below"]); expect(counted).toEqual([]);
    } finally { delete (window as any).IntersectionObserver; }
  });
  it("shows the ad that suits the page and the visitor: an employer sees employer ads only", () => {
    const c = ad({ ad_id: "c", audience: "candidate" }), e = ad({ ad_id: "e", audience: "employer" });
    mount(<AdSlot placement="employers-end" rotateMs={0} />, "/employers"); ready([c, e], "employer"); expect(screen.getByTestId("ad-e")).toBeTruthy(); expect(screen.queryByTestId("ad-c")).toBeNull();
    cleanup(); act(() => resetRuntime()); mount(<AdSlot placement="platform-end" rotateMs={0} />, "/platform"); ready([c, e], "candidate"); expect(screen.getByTestId("ad-c")).toBeTruthy(); expect(screen.queryByTestId("ad-e")).toBeNull();
  });
  it("rotates between eligible ads while the page is open", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);                       // no exploration, so the order is exactly the rotation
    const a = ad({ ad_id: "a" }), b = ad({ ad_id: "b" }); mount(<AdSlot placement="home-end" rotateMs={1000} />); ready([a, b]);
    const shown = [document.querySelector("[data-ad-id]")!.getAttribute("data-ad-id")];
    for (let i = 0; i < 6; i++) { act(() => { vi.advanceTimersByTime(1000); }); shown.push(document.querySelector("[data-ad-id]")!.getAttribute("data-ad-id")); }
    expect(new Set(shown)).toEqual(new Set(["a", "b"])); expect(shown.join("")).not.toMatch(/(a{3}|b{3})/);
    const changes = shown.filter((x, i) => i === 0 || x !== shown[i - 1]).length;           // each ad put on show is counted once; the same ad staying on show is not counted again
    expect(counted.filter((c) => c[1] === "impression").length).toBe(changes);
  });
  it("chooses again when the ad on show is withdrawn from the list", () => {
    const a = ad({ ad_id: "a" }), b = ad({ ad_id: "b" }); mount(<AdSlot placement="home-end" rotateMs={0} />); ready([a]); expect(screen.getByTestId("ad-a")).toBeTruthy();
    act(() => setAds([b])); expect(screen.queryByTestId("ad-a")).toBeNull(); expect(screen.getByTestId("ad-b")).toBeTruthy();
  });
  it("a failure while choosing shows no ad and does not break the page", () => {
    const bad = { ...ad(), topics: null } as unknown as AdRecord;
    expect(() => { mount(<><p>The page</p><AdSlot placement="home-end" rotateMs={0} /></>); ready([bad]); }).not.toThrow(); expect(screen.getByText("The page")).toBeTruthy();
  });
  it("is chosen again on the next page, and the page's own space follows the route", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const a = ad({ ad_id: "a" }), b = ad({ ad_id: "b" }); let go!: (p: string) => void;
    const Nav = () => { const nav = useNavigate(); go = (p) => nav(p); return null; };
    render(<MemoryRouter initialEntries={["/"]}><Nav /><RouteAdSlot /></MemoryRouter>); ready([a, b]);
    const first = document.querySelector("[data-ad-id]")!.getAttribute("data-ad-id"); expect(screen.getByTestId("ad-slot-home-end")).toBeTruthy();
    act(() => go("/platform")); expect(screen.getByTestId("ad-slot-platform-end")).toBeTruthy(); expect(document.querySelector("[data-ad-id]")!.getAttribute("data-ad-id")).not.toBe(first);
    act(() => go("/login")); expect(document.querySelector("[data-testid^='ad-slot']")).toBeNull();
  });
});

describe("the pop-up", () => {
  const popup = (ads = [ad({ ad_id: "p" })], path = "/", viewer: "visitor" | "candidate" | "employer" = "visitor") => { const r = mount(<AdPopup />, path); ready(ads, viewer); return r; };
  const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

  it("does not appear at once: it comes a few seconds after the page opens, as a small labelled card", () => {
    popup(); expect(screen.queryByTestId("ad-popup")).toBeNull(); tick(POPUP_DELAY_MS - 100); expect(screen.queryByTestId("ad-popup")).toBeNull();
    tick(200); const p = screen.getByTestId("ad-popup"); expect(p.getAttribute("aria-label")).toBe("From The 3rd Academy"); expect(p.getAttribute("role")).toBe("complementary");
    tick(60); expect(p.getAttribute("data-state")).toBe("open"); expect(counted).toEqual([["p", "impression", "popup"]]);
  });
  it("closes by itself after a few seconds and is gone", () => {
    popup(); tick(POPUP_DELAY_MS + 100); const p = screen.getByTestId("ad-popup"); tick(POPUP_STAY_MS - 300); expect(p.getAttribute("data-state")).toBe("open");
    tick(400); expect(screen.getByTestId("ad-popup").getAttribute("data-state")).toBe("closed"); tick(400); expect(screen.queryByTestId("ad-popup")).toBeNull();
  });
  it("closes at once with the close button, and with Escape", () => {
    popup(); tick(POPUP_DELAY_MS + 100); fireEvent.click(screen.getByLabelText("Close this message")); tick(300); expect(screen.queryByTestId("ad-popup")).toBeNull();
    cleanup(); act(() => resetRuntime()); window.sessionStorage.clear(); popup(); tick(POPUP_DELAY_MS + 100); expect(screen.getByTestId("ad-popup")).toBeTruthy(); fireEvent.keyDown(document, { key: "Escape" }); tick(300); expect(screen.queryByTestId("ad-popup")).toBeNull();
  });
  it("with reduced motion it goes without waiting for the slide", () => {
    reduced(true); popup(); tick(POPUP_DELAY_MS + 100); fireEvent.keyDown(document, { key: "Escape" }); tick(1); expect(screen.queryByTestId("ad-popup")).toBeNull();
  });
  it("opens once a visit: not again after it has closed, not on the next page, not in a new copy of the page in the same visit", () => {
    popup(); tick(POPUP_DELAY_MS + 100); tick(POPUP_STAY_MS + 500); expect(screen.queryByTestId("ad-popup")).toBeNull(); tick(60_000); expect(screen.queryByTestId("ad-popup")).toBeNull();
    cleanup(); act(() => resetRuntime()); popup(); tick(POPUP_DELAY_MS * 3); expect(screen.queryByTestId("ad-popup")).toBeNull(); expect(counted.filter((c) => c[2] === "popup").length).toBe(1);
  });
  it("opens once even when the visit's storage is broken", () => {
    const real = Object.getOwnPropertyDescriptor(window, "sessionStorage")!;
    Object.defineProperty(window, "sessionStorage", { configurable: true, get() { throw new Error("SecurityError"); } });
    try { popup(); tick(POPUP_DELAY_MS + 100); expect(screen.getByTestId("ad-popup")).toBeTruthy(); tick(POPUP_STAY_MS + 500); tick(POPUP_DELAY_MS * 3); expect(screen.queryByTestId("ad-popup")).toBeNull(); }
    finally { Object.defineProperty(window, "sessionStorage", real); }
  });
  it("never opens on a page that is not on the list: sign-in, sign-up, contact, payment, meetings, guest links, reports, signed-in screens", () => {
    for (const path of ["/login", "/join", "/join/abc", "/get-started", "/contact", "/meetings", "/meet/42", "/board-forum", "/report", "/verify/ber/1", "/dashboard/candidate", "/dashboard/employer/x", "/dashboard/admin/ads", "/checkout", "/privacy", "/terms"]) {
      window.sessionStorage.clear(); const { unmount } = popup([ad()], path); tick(POPUP_DELAY_MS * 3); expect(screen.queryByTestId("ad-popup"), path).toBeNull(); unmount(); act(() => resetRuntime());
    }
  });
  it("is taken away at once when the visitor moves to a page that is not on the list", () => {
    let go!: (p: string) => void; const Nav = () => { const nav = useNavigate(); go = (p) => nav(p); return null; };
    render(<MemoryRouter initialEntries={["/"]}><Nav /><AdPopup /></MemoryRouter>); ready([ad()]); tick(POPUP_DELAY_MS + 100); expect(screen.getByTestId("ad-popup")).toBeTruthy();
    act(() => go("/login")); tick(300); expect(screen.queryByTestId("ad-popup")).toBeNull();
  });
  it("waits while someone is in a field, and comes only after they have stopped", () => {
    mount(<><input data-testid="field" /><AdPopup /></>); ready([ad()]); (screen.getByTestId("field") as HTMLInputElement).focus();
    tick(POPUP_DELAY_MS + 100); expect(screen.queryByTestId("ad-popup")).toBeNull(); tick(6000); expect(screen.queryByTestId("ad-popup")).toBeNull();
    (screen.getByTestId("field") as HTMLInputElement).blur(); tick(TYPING_QUIET_MS + 2500); expect(screen.getByTestId("ad-popup")).toBeTruthy();
  });
  it("waits for a moment after the last key was pressed, even outside a field", () => {
    popup(); tick(POPUP_DELAY_MS - 500); fireEvent.keyDown(document.body, { key: "a" }); tick(1000); expect(screen.queryByTestId("ad-popup")).toBeNull(); tick(TYPING_QUIET_MS + 2500); expect(screen.getByTestId("ad-popup")).toBeTruthy();
  });
  it("does not open over a form with fields to fill in", () => {
    mount(<><form><input type="email" /></form><AdPopup /></>); ready([ad()]); tick(POPUP_DELAY_MS + 100); expect(screen.queryByTestId("ad-popup")).toBeNull();
    tick(POPUP_STAY_MS - 1000); expect(screen.queryByTestId("ad-popup")).toBeNull();      // still not, while the form is there and the pop-up could have come and not yet gone
    cleanup(); act(() => resetRuntime()); window.sessionStorage.clear(); visitStore.remove(POPUP_KEY);
    mount(<><form hidden><input type="email" /></form><form><input type="hidden" /><button type="submit">Send</button></form><AdPopup /></>); ready([ad()]); tick(POPUP_DELAY_MS + 100);
    expect(screen.getByTestId("ad-popup")).toBeTruthy();                                    // a form with nothing to fill in, or hidden, does not stop it
  });
  it("waits in a text area, a menu or an editable block just as in an input, but not for a tick box", () => {
    for (const make of [() => <textarea data-testid="f" />, () => <select data-testid="f"><option>a</option></select>, () => <div data-testid="f" contentEditable suppressContentEditableWarning tabIndex={0} />]) {
      const { unmount } = mount(<>{make()}<AdPopup /></>); ready([ad()]); const el = screen.getByTestId("f") as HTMLElement; el.focus(); if (el.getAttribute("contenteditable") !== null) Object.defineProperty(el, "isContentEditable", { value: true });
      expect(document.activeElement).toBe(el); tick(POPUP_DELAY_MS + 100); expect(screen.queryByTestId("ad-popup"), el.tagName).toBeNull(); unmount(); act(() => resetRuntime()); window.sessionStorage.clear(); visitStore.remove(POPUP_KEY);
    }
    mount(<><input type="checkbox" data-testid="f" /><AdPopup /></>); ready([ad()]); (screen.getByTestId("f") as HTMLInputElement).focus(); tick(POPUP_DELAY_MS + 100); expect(screen.getByTestId("ad-popup")).toBeTruthy();
  });
  it("takes no focus and traps none", () => {
    mount(<><button data-testid="before">before</button><AdPopup /><button data-testid="after">after</button></>); ready([ad()]); (screen.getByTestId("before") as HTMLButtonElement).focus();
    tick(POPUP_DELAY_MS + 100); const p = screen.getByTestId("ad-popup"); expect(document.activeElement).toBe(screen.getByTestId("before")); expect(p.contains(document.activeElement)).toBe(false);
    expect(p.querySelector("[tabindex]")).toBeNull(); expect(p.getAttribute("aria-modal")).toBeNull(); (screen.getByTestId("after") as HTMLButtonElement).focus(); expect(document.activeElement).toBe(screen.getByTestId("after"));
  });
  it("shows only an ad made for the pop-up, for this side of the site, and nothing when there is none", () => {
    popup([ad({ format: "inline" }), ad({ status: "paused", format: "both" })]); tick(POPUP_DELAY_MS * 3); expect(screen.queryByTestId("ad-popup")).toBeNull();
    cleanup(); act(() => resetRuntime()); popup([ad({ ad_id: "c", audience: "candidate" }), ad({ ad_id: "e", audience: "employer" })], "/", "employer"); tick(POPUP_DELAY_MS + 100); expect(document.querySelector("[data-ad-id='e']")).toBeTruthy(); expect(document.querySelector("[data-ad-id='c']")).toBeNull();
  });
  it("clicking its button counts a click and closes it", () => {
    popup([ad({ ad_id: "p" })]); tick(POPUP_DELAY_MS + 100); fireEvent.click(screen.getByTestId("ad-button")); tick(300);
    expect(counted).toEqual([["p", "impression", "popup"], ["p", "click", "popup"]]); expect(screen.queryByTestId("ad-popup")).toBeNull();
  });
});

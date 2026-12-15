/**
 * What the ads system knows about the site: the topics a page can have, the places an ad can sit, and which page has which. Pure, so the mapping is tested without a browser.
 * The two lists below are the same as the database's (ad_known_topics, ad_known_placements in migration 20270269); a test keeps them equal.
 */
export const TOPICS = ["home", "platform", "employers", "schools", "learning", "trust", "careers", "support"] as const;
export type Topic = (typeof TOPICS)[number];

export const TOPIC_LABEL: Record<Topic, string> = {
  home: "Home page", platform: "How it works (candidates)", employers: "Employer pages", schools: "School pages", learning: "Blog and learning", trust: "About, security and press", careers: "Careers", support: "Help",
};

/** the places an inline ad can sit (one reserved space per public page), and the pop-up */
export const SLOTS = ["home-end", "platform-end", "employers-end", "schools-end", "about-end", "careers-end", "press-end", "blog-end", "post-end", "help-end", "security-end"] as const;
export type Slot = (typeof SLOTS)[number];
export const POPUP = "popup" as const;
export const PLACEMENTS = [...SLOTS, POPUP] as const;
export type Placement = (typeof PLACEMENTS)[number];

export type Audience = "candidate" | "employer" | "both";
export type Format = "inline" | "popup" | "both";
/** which side of the site a page leans to: employer pages lean to employers, how-it-works to candidates, the rest to neither */
export type Lean = "candidate" | "employer" | "neutral";

interface Route { test: RegExp; topic: Topic; lean: Lean; slot: Slot | null; popup: boolean }

/**
 * Every public page that may carry an ad. A page that is not here carries none: sign-in and sign-up forms, the contact form, payment, the meeting rooms, guest links, report access and
 * verification, and every signed-in screen. The pop-up is allowed only where `popup` is true.
 */
const ROUTES: Route[] = [
  { test: /^\/$/, topic: "home", lean: "neutral", slot: "home-end", popup: true },
  { test: /^\/platform\/?$/, topic: "platform", lean: "candidate", slot: "platform-end", popup: true },
  { test: /^\/employers\/?$/, topic: "employers", lean: "employer", slot: "employers-end", popup: true },
  { test: /^\/schools\/?$/, topic: "schools", lean: "neutral", slot: "schools-end", popup: true },
  { test: /^\/about\/?$/, topic: "trust", lean: "neutral", slot: "about-end", popup: true },
  { test: /^\/careers\/?$/, topic: "careers", lean: "candidate", slot: "careers-end", popup: true },
  { test: /^\/press\/?$/, topic: "trust", lean: "neutral", slot: "press-end", popup: true },
  { test: /^\/blog\/?$/, topic: "learning", lean: "neutral", slot: "blog-end", popup: true },
  { test: /^\/blog\/[^/]+\/?$/, topic: "learning", lean: "neutral", slot: "post-end", popup: true },
  { test: /^\/help\/?$/, topic: "support", lean: "neutral", slot: "help-end", popup: true },
  { test: /^\/security\/?$/, topic: "trust", lean: "neutral", slot: "security-end", popup: true },
];

const route = (pathname: string): Route | null => ROUTES.find((r) => r.test.test(pathname)) ?? null;

export const pageTopic = (pathname: string): Topic | null => route(pathname)?.topic ?? null;
export const pageLean = (pathname: string): Lean => route(pathname)?.lean ?? "neutral";
/** the inline space on this page, if it has one */
export const slotForPath = (pathname: string): Slot | null => route(pathname)?.slot ?? null;
/** whether a pop-up may open on this page */
export const popupAllowedOnPath = (pathname: string): boolean => route(pathname)?.popup ?? false;

/**
 * What search engines and link previews show for each public page. One table, so the page titles, descriptions, canonical addresses and the sitemap cannot drift apart
 * (the sitemap in public/sitemap.xml is checked against this table by a test). Wording follows the site's own: a dated record of how conduct shows up across
 * workplace-pressure moments, observed by a mentor over time, released only by the person.
 */
export const SITE = "https://the3rdacademy.com";
export const SITE_NAME = "The 3rd Academy";

export interface PageMeta { title: string; description: string; index: boolean }

const page = (title: string, description: string): PageMeta => ({ title: `${title} | ${SITE_NAME}`, description, index: true });

export const PAGES: Record<string, PageMeta> = {
  "/": { title: `${SITE_NAME} | A dated record of workplace conduct`, index: true, description: "The 3rd Academy keeps a dated record of how your conduct shows up across workplace-pressure moments, built through mentor-led observation. You decide who reads it." },
  "/platform": page("Platform", "Mentor-led observation, a Growth Log and a Behavioral Evidence Report: how the record is built, and how you control who reads it."),
  "/employers": page("For Employers", "Review a Behavioral Evidence Report the individual has released to you: observed conduct, dated, and clear about where the evidence stops. The hiring decision stays with you."),
  "/schools": page("Civic Access Lab for Schools", "Begin the record before the first job. The Civic Access Lab helps schools observe conduct in classroom-work moments and carry the log forward at graduation."),
  "/about": page("About", "Education shows what you studied. Credentials show what you are qualified to do. We keep a dated record of how your conduct shows up, and you decide who reads it."),
  "/get-started": page("Get started", "Choose your path and create your account to begin building a dated record of how your conduct shows up across workplace-pressure moments."),
  "/join": page("Join", "Join The 3rd Academy and start your record. Mentor-led observation over time, with you in control of who reads it."),
  "/help": page("Help", "Answers about The 3rd Academy: getting started, the Behavioral Evidence Report, mentors, employers and schools."),
  "/contact": page("Contact", "Write to The 3rd Academy at hello@the3rdacademy.com."),
  "/careers": page("Careers", "Work with The 3rd Academy."),
  "/press": page("Press", "Press information and contact for The 3rd Academy."),
  "/blog": page("Blog", "Notes from The 3rd Academy on conduct, evidence and hiring."),
  "/privacy": page("Privacy", "How The 3rd Academy handles your information, and how you control who reads your record."),
  "/terms": page("Terms", "The terms of use for The 3rd Academy."),
  "/security": page("Security", "How The 3rd Academy protects the record, and how to report a security concern."),
};


export function metaFor(pathname: string): PageMeta & { path: string } {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (PAGES[path]) return { ...PAGES[path], path };
  if (path.startsWith("/blog/")) return { ...PAGES["/blog"], path, index: true };
  // everything not listed above (dashboards, sign-in, verification, print views, unknown addresses) keeps the plain site title and stays out of search results
  return { title: SITE_NAME, description: PAGES["/"].description, index: false, path };
}

function setMeta(attr: "name" | "property", key: string, value: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) { el = document.createElement("meta"); el.setAttribute(attr, key); document.head.appendChild(el); }
  el.setAttribute("content", value);
}

export function applyMeta(pathname: string) {
  const m = metaFor(pathname);
  const url = `${SITE}${m.path === "/" ? "" : m.path}`;
  document.title = m.title;
  setMeta("name", "description", m.description);
  setMeta("property", "og:title", m.title);
  setMeta("property", "og:description", m.description);
  setMeta("property", "og:url", url);
  setMeta("name", "twitter:title", m.title);
  setMeta("name", "twitter:description", m.description);
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) { link = document.createElement("link"); link.setAttribute("rel", "canonical"); document.head.appendChild(link); }
  link.setAttribute("href", m.index ? url : SITE);
  setMeta("name", "robots", m.index ? "index, follow" : "noindex, nofollow");
}

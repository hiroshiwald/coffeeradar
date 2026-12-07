import { XMLParser } from "fast-xml-parser";
import { logger } from "./logger";
import { fetchBody } from "./feedValidator";

// A home page can list any number of feed links; try only the first few.
const MAX_LINKED_FEEDS = 10;
// Feed <link> tags sit in <head>. The link regex is quadratic on hostile input
// (1 MB of "<link " takes about 65 s), so scan only the start of the page:
// 100,000 characters take under 1 s at worst.
const MAX_HTML_SCAN_CHARS = 100_000;

const COMMON_FEED_PATHS = [
  "/feed",
  "/rss",
  "/atom.xml",
  "/feeds/all.atom.xml",
  "/blogs/news.atom",
  "/collections/all.atom",
  "/collections/coffee.atom",
  "/products.atom",
  "/?format=rss",
  "/?feed=rss2",
  "/index.xml",
];

function normalizeBaseUrl(url: string): string {
  const u = new URL(url);
  u.hash = "";
  u.search = "";
  return u.toString().replace(/\/$/, "");
}

function maybeAbsolute(base: string, link: string): string {
  try {
    return new URL(link, base).toString();
  } catch {
    return link;
  }
}

// Each fetch, body included, ends within FEED_TIMEOUT_MS (fetchBody).
async function fetchText(url: string): Promise<string | null> {
  const res = await fetchBody(url);
  if (res === null || !res.ok) return null;
  return res.body;
}

function looksLikeFeed(body: string): boolean {
  const sample = body.slice(0, 5000).toLowerCase();
  return sample.includes("<rss") || sample.includes("<feed") || sample.includes("<rdf:rdf");
}

function isValidFeedUrl(url: string, body: string): boolean {
  if (!looksLikeFeed(body)) return false;
  try {
    const parser = new XMLParser({ ignoreAttributes: false });
    const parsed = parser.parse(body);
    return !!(parsed?.rss || parsed?.feed || parsed?.["rdf:RDF"] || parsed?.["rdf:rdf"] || url.includes(".atom") || url.includes("rss"));
  } catch (err) {
    logger.warn("feedDiscovery: invalid feed XML", { url, err });
    return false;
  }
}

function discoverFeedLinksFromHtml(html: string, baseUrl: string): string[] {
  const matches = [...html.matchAll(/<link[^>]+(?:type=["'](?:application\/rss\+xml|application\/atom\+xml|application\/xml|text\/xml)["'])[^>]*>/gi)];
  const hrefs: string[] = [];
  for (const m of matches) {
    const tag = m[0];
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
    if (href) hrefs.push(maybeAbsolute(baseUrl, href));
  }
  return hrefs;
}

// Fetches every candidate at once and returns the first valid feed in list
// order. Each fetch ends within FEED_TIMEOUT_MS, so this step does too.
async function firstValidFeed(candidates: string[]): Promise<string | null> {
  const bodies = await Promise.all(candidates.map((url) => fetchText(url)));
  for (let i = 0; i < candidates.length; i++) {
    const body = bodies[i];
    if (body !== null && isValidFeedUrl(candidates[i], body)) return candidates[i];
  }
  return null;
}

/**
 * Find a store's feed: first the feed links on its home page, then common feed
 * paths. Three network steps of at most FEED_TIMEOUT_MS each, plus a capped HTML
 * scan, keep the owner's Quick Add request about 15 seconds at worst, well
 * inside the 60-second function limit.
 */
export async function discoverFeedFromStoreUrl(storeUrl: string): Promise<{
  ok: boolean;
  website: string;
  feedUrl?: string;
  method?: string;
  message: string;
}> {
  const website = normalizeBaseUrl(storeUrl);

  const homeHtml = await fetchText(website);
  if (homeHtml) {
    const links = discoverFeedLinksFromHtml(homeHtml.slice(0, MAX_HTML_SCAN_CHARS), website).slice(0, MAX_LINKED_FEEDS);
    const linked = await firstValidFeed(links);
    if (linked) {
      return { ok: true, website, feedUrl: linked, method: "html-autodiscovery", message: `Discovered feed via HTML link: ${linked}` };
    }
  }

  const common = await firstValidFeed(COMMON_FEED_PATHS.map((path) => maybeAbsolute(`${website}/`, path)));
  if (common) {
    return { ok: true, website, feedUrl: common, method: "common-path", message: `Discovered feed via common path: ${common}` };
  }

  return {
    ok: false,
    website,
    message: "Could not automatically discover a valid RSS/Atom feed from that store URL.",
  };
}

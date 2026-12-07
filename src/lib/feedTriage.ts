import { XMLParser } from "fast-xml-parser";
import { FeedSource } from "./types";
import { FEED_TIMEOUT_MS } from "./constants";
import { logger } from "./logger";

/**
 * Two-step triage for failed feed sources:
 *
 *   Step 1: Is the roaster site still alive? (root-URL reachability check)
 *   Step 2: If alive, try to reconstruct a working feed by crawling common
 *           product-listing paths (and anchors whose text matches a keyword
 *           whitelist) and probing feed extensions on each candidate page.
 *
 * Returns one of four statuses per source:
 *   - "recommend_deletion" → strong evidence the site is gone (see checkSite)
 *   - "recommend_add"      → a working feed was found, admin should approve
 *   - "manual_review"      → no feed found, or the site did not show its home page
 *   - "incomplete"         → the caller's shouldStop() ended the probe early
 *
 * This module deliberately does NOT call discoverFeedFromStoreUrl from
 * feedDiscovery.ts (which remains the autodiscovery path used elsewhere).
 * The triage pipeline is product-page-first, whereas autodiscovery is
 * feed-path-first, so they are kept separate.
 */

export type TriageStatus = "recommend_deletion" | "recommend_add" | "manual_review" | "incomplete";

export interface TriageDiagnostics {
  siteAlive: boolean;
  rootStatus?: number;
  rootFinalHost?: string;
  productPagesProbed: string[];
  feedUrlsProbed: string[];
}

export interface TriageResult {
  site: string;
  sourceUrl: string;
  name: string;
  status: TriageStatus;
  // What the home-page check found, for example "ok", "timeout" or "http_503".
  siteCheck: string;
  recommendation: string;
  discoveredFeedUrl?: string;
  discoveredWebsite?: string;
  diagnostics: TriageDiagnostics;
}

const STATIC_PRODUCT_PATHS = [
  "/collections/all",
  "/collections/coffee",
  "/collections/coffees",
  "/shop",
  "/products",
  "/store",
];

const LINK_KEYWORDS = ["all coffees", "coffees", "shop", "products", "collections"];

// Order matters: probe dotted extensions before path segments so Shopify-style
// `/collections/all.atom` is discovered before `/collections/all/feed`.
// "?format=rss" is Squarespace's feed for a page such as /shop; it is a query
// parameter, so buildFeedUrls sets it with URLSearchParams.
const FEED_SUFFIXES = [".atom", "?format=rss", ".rss", "/feed", "/rss", "/atom"];

const MAX_PRODUCT_CANDIDATES = 12;

const DEFAULT_HEADERS: Record<string, string> = {
  "User-Agent": "CoffeeRadar/1.0",
  Accept:
    "text/html,application/xhtml+xml,application/xml,application/atom+xml,application/rss+xml,text/xml",
};

interface FetchOutcome {
  response: Response | null;
  // Why the fetch threw; null when a response arrived.
  failure: string | null;
}

// Node's fetch puts the system error code on err.cause.
function fetchFailure(err: unknown): string {
  if (!(err instanceof Error)) return "network_error";
  if (err.name === "TimeoutError") return "timeout";
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  if (code === "ENOTFOUND") return "dns_not_found";
  if (code === "ECONNREFUSED") return "connection_refused";
  return "network_error";
}

// The timeout signal is never cleared, so it also ends the callers' later body
// reads. That keeps every fetch, body included, inside FEED_TIMEOUT_MS, which
// the repair runner's time budget assumes. A probe is two fetches (HEAD, then GET).
async function safeFetch(
  url: string,
  method: "GET" | "HEAD" = "GET",
  redirect: RequestRedirect = "follow",
): Promise<FetchOutcome> {
  try {
    const res = await fetch(url, {
      method,
      headers: DEFAULT_HEADERS,
      redirect,
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
      cache: "no-store",
    });
    return { response: res, failure: null };
  } catch (err) {
    logger.warn("feedTriage: fetch threw", { url, method, err });
    return { response: null, failure: fetchFailure(err) };
  }
}

function normalizeRootUrl(url: string): string | null {
  try {
    const u = new URL(url);
    u.hash = "";
    u.search = "";
    u.pathname = "/";
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function rootOf(source: FeedSource): string | null {
  if (source.website) {
    const w = normalizeRootUrl(source.website);
    if (w) return w;
  }
  return normalizeRootUrl(source.url);
}

/**
 * Registrable-domain comparison with a cheap `www.` strip. A proper PSL
 * implementation would be more accurate, but the cost of a false positive
 * here is just one extra dismiss click for the admin.
 */
function sameRegistrableDomain(a: string, b: string): boolean {
  const strip = (h: string) => h.toLowerCase().replace(/^www\./, "");
  return strip(a) === strip(b);
}

// "dead" can lead to deletion and to an automatic turn-off, so it needs strong
// evidence. "blocked" means the site may be up but did not show us its home
// page: slow, an error page, bot protection, or a move to another domain.
// "alive" means the feeds are worth probing.
type SiteVerdict = "alive" | "dead" | "blocked";

interface SiteCheckResult {
  verdict: SiteVerdict;
  // "ok" when the home page loaded, otherwise why not, for example "http_403",
  // "timeout" or "http_503".
  reason: string;
  rootStatus?: number;
  rootFinalHost?: string;
  rootHtml?: string;
}

const DEAD_FETCH_FAILURES = new Set(["dns_not_found", "connection_refused"]);
const DEAD_STATUSES = new Set([404, 410]);
// The site is up but refuses this page; its feeds may still answer, so they are probed.
const GATED_STATUSES = new Set([401, 403]);

function finalHostOf(res: Response, rootUrl: string): string {
  try {
    return new URL(res.url || rootUrl).hostname;
  } catch {
    return new URL(rootUrl).hostname;
  }
}

function verdictForFailure(failure: string | null): SiteCheckResult {
  const reason = failure ?? "network_error";
  return { verdict: DEAD_FETCH_FAILURES.has(reason) ? "dead" : "blocked", reason };
}

// The followed fetch can fail on a redirect target on another domain, which
// says nothing about the roaster. Ask the home page again without following
// redirects: only a failure of the roaster's own host counts as dead. This
// adds one fetch, and only on the dead path.
async function confirmDead(rootUrl: string): Promise<SiteCheckResult> {
  const { response, failure } = await safeFetch(rootUrl, "GET", "manual");
  if (!response) return verdictForFailure(failure);
  const redirected = response.status >= 300 && response.status < 400;
  return {
    verdict: "blocked",
    reason: redirected ? "redirect_target_failed" : "network_error",
    rootStatus: response.status,
  };
}

/**
 * Dead: the domain does not exist, the server refuses connections, or the
 * home page answers 404 or 410. 401 and 403 count as alive, so the feeds are
 * still probed. Anything else that is not a 2xx page on the same domain is
 * "blocked". Bot protection answers 403, 429 or 503 to server IPs while the
 * site works in a browser.
 */
async function checkSite(rootUrl: string): Promise<SiteCheckResult> {
  const { response, failure } = await safeFetch(rootUrl, "GET");
  if (!response) {
    const result = verdictForFailure(failure);
    if (result.verdict === "dead") return confirmDead(rootUrl);
    return result;
  }

  const status = response.status;
  const finalHost = finalHostOf(response, rootUrl);
  const found = { rootStatus: status, rootFinalHost: finalHost };
  if (!sameRegistrableDomain(finalHost, new URL(rootUrl).hostname)) {
    return { verdict: "blocked", reason: "redirected_offsite", ...found };
  }
  if (DEAD_STATUSES.has(status)) return { verdict: "dead", reason: `http_${status}`, ...found };
  if (GATED_STATUSES.has(status)) return { verdict: "alive", reason: `http_${status}`, ...found };
  if (!response.ok) return { verdict: "blocked", reason: `http_${status}`, ...found };

  const html = await response.text().catch(() => "");
  return { verdict: "alive", reason: "ok", ...found, rootHtml: html };
}

/** Combine visible text, aria-label, and title into a single lowercase search blob. */
function anchorTextBlob(attrs: string, innerHtml: string): string {
  const visible = innerHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  const aria = attrs.match(/aria-label\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase() ?? "";
  const title = attrs.match(/title\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase() ?? "";
  return `${visible} ${aria} ${title}`;
}

/**
 * Parse anchors out of the root HTML and keep those whose visible text (or
 * an attribute like aria-label) contains a keyword. Resolve hrefs to absolute
 * URLs and drop off-domain links.
 */
function crawlKeywordAnchors(html: string, rootUrl: string): string[] {
  const rootHost = new URL(rootUrl).hostname;
  const found: string[] = [];
  const seen = new Set<string>();

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const m of html.matchAll(anchorRe)) {
    const attrs = m[1] ?? "";
    const inner = m[2] ?? "";

    const hrefMatch = attrs.match(/href\s*=\s*["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const href = hrefMatch[1];

    const textBlob = anchorTextBlob(attrs, inner);
    const hit = LINK_KEYWORDS.some((kw) => textBlob.includes(kw));
    if (!hit) continue;

    let abs: string;
    try {
      abs = new URL(href, rootUrl).toString();
    } catch {
      continue;
    }

    let absHost: string;
    try {
      absHost = new URL(abs).hostname;
    } catch {
      continue;
    }
    if (!sameRegistrableDomain(absHost, rootHost)) continue;

    // Strip fragment so /shop#foo and /shop collapse.
    const u = new URL(abs);
    u.hash = "";
    const clean = u.toString();

    if (seen.has(clean)) continue;
    seen.add(clean);
    found.push(clean);
  }

  return found;
}

function collectProductPageCandidates(rootUrl: string, rootHtml: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const push = (u: string) => {
    if (seen.has(u)) return;
    seen.add(u);
    out.push(u);
  };

  for (const path of STATIC_PRODUCT_PATHS) {
    try {
      push(new URL(path, rootUrl + "/").toString().replace(/\/$/, ""));
    } catch {
      // ignore bad URL
    }
  }

  for (const anchor of crawlKeywordAnchors(rootHtml, rootUrl)) {
    push(anchor.replace(/\/$/, ""));
  }

  return out.slice(0, MAX_PRODUCT_CANDIDATES);
}

export function buildFeedUrls(productPageUrl: string): string[] {
  const trimmed = productPageUrl.replace(/\/$/, "");
  const urls: string[] = [];
  for (const suffix of FEED_SUFFIXES) {
    if (suffix === "?format=rss") {
      const u = new URL(trimmed);
      u.searchParams.set("format", "rss");
      urls.push(u.toString());
      continue;
    }
    urls.push(`${trimmed}${suffix}`);
  }
  return urls;
}

function contentTypeLooksLikeFeed(contentType: string | null): boolean {
  if (!contentType) return false;
  const ct = contentType.toLowerCase();
  return ct.includes("xml") || ct.includes("rss") || ct.includes("atom");
}

/**
 * Accept XML that fast-xml-parser parses into an object rooted at a known
 * feed container with at least one entry/item. Handles single-vs-array
 * children (fast-xml-parser returns the lone child as an object, not a
 * 1-element array).
 */
function xmlHasFeedEntries(body: string): boolean {
  try {
    const parser = new XMLParser({ ignoreAttributes: false });
    const parsed = parser.parse(body);
    if (!parsed || typeof parsed !== "object") return false;

    const countChild = (node: unknown): number => {
      if (node == null) return 0;
      if (Array.isArray(node)) return node.length;
      return 1;
    };

    const feed = (parsed as Record<string, unknown>).feed as
      | Record<string, unknown>
      | undefined;
    if (feed && countChild(feed.entry) >= 1) return true;

    const rss = (parsed as Record<string, unknown>).rss as Record<string, unknown> | undefined;
    if (rss) {
      const channel = rss.channel as Record<string, unknown> | undefined;
      if (channel && countChild(channel.item) >= 1) return true;
    }

    const rdf = ((parsed as Record<string, unknown>)["rdf:RDF"] ??
      (parsed as Record<string, unknown>)["rdf:rdf"]) as Record<string, unknown> | undefined;
    if (rdf && countChild(rdf.item) >= 1) return true;

    return false;
  } catch (err) {
    logger.warn("feedTriage: XML parse failed", { err });
    return false;
  }
}

interface ProbeResult {
  ok: boolean;
  reason: string;
  contentType?: string;
  status?: number;
}

async function probeFeedCandidate(url: string): Promise<ProbeResult> {
  // Try HEAD first — cheap and tells us if the candidate is reachable and
  // whether content-type looks feed-ish. Fall back to GET on 405/501 or if
  // HEAD succeeds (we still need the body to validate).
  const head = await safeFetch(url, "HEAD");
  if (head.response) {
    const status = head.response.status;
    if (status === 404 || status === 410) {
      return { ok: false, reason: `http_${status}`, status };
    }
    if (status !== 405 && status !== 501 && !head.response.ok) {
      return { ok: false, reason: `http_${status}`, status };
    }
    const headCt = head.response.headers.get("content-type");
    // If HEAD returned a content-type that clearly isn't a feed, skip GET.
    if (head.response.ok && headCt && !contentTypeLooksLikeFeed(headCt)) {
      // Some servers return text/html on HEAD but xml on GET. To keep HEAD
      // useful as a fast reject, only short-circuit when HEAD's content-type
      // is definitively not-xml AND the response was ok.
      return { ok: false, reason: "wrong_content_type_head", contentType: headCt, status };
    }
  }

  const get = await safeFetch(url, "GET");
  if (!get.response) {
    return { ok: false, reason: "fetch_failed" };
  }
  const res = get.response;
  if (!res.ok) {
    return { ok: false, reason: `http_${res.status}`, status: res.status };
  }

  const contentType = res.headers.get("content-type");
  if (!contentTypeLooksLikeFeed(contentType)) {
    return { ok: false, reason: "wrong_content_type", contentType: contentType ?? undefined, status: res.status };
  }

  const body = (await res.text().catch(() => "")).trim();
  if (!body) {
    return { ok: false, reason: "empty_body", contentType: contentType ?? undefined, status: res.status };
  }

  if (!xmlHasFeedEntries(body)) {
    return { ok: false, reason: "no_entries", contentType: contentType ?? undefined, status: res.status };
  }

  return { ok: true, reason: "ok", contentType: contentType ?? undefined, status: res.status };
}

function buildAliveDiagnostics(
  alive: SiteCheckResult,
  productPages: string[],
  feedUrlsProbed: string[],
): TriageDiagnostics {
  return {
    siteAlive: true,
    rootStatus: alive.rootStatus,
    rootFinalHost: alive.rootFinalHost,
    productPagesProbed: productPages,
    feedUrlsProbed,
  };
}

const RECOMMENDATIONS: Record<"recommend_add" | "manual_review" | "incomplete", string> = {
  recommend_add: "Discovered a working feed. Recommend add.",
  manual_review: "Site is alive but no feed could be reconstructed automatically. Manual review needed.",
  incomplete: "Stopped before every candidate was probed.",
};

/**
 * Crawl product pages and probe feed extensions; return recommend_add,
 * manual_review, or incomplete when shouldStop() turns true between probes.
 * The source's own URL is never offered as its replacement.
 */
async function probeForWorkingFeed(
  source: FeedSource,
  root: string,
  alive: SiteCheckResult,
  shouldStop: () => boolean,
): Promise<TriageResult> {
  const productPages = alive.rootHtml
    ? collectProductPageCandidates(root, alive.rootHtml)
    : STATIC_PRODUCT_PATHS.map((p) =>
        new URL(p, root + "/").toString().replace(/\/$/, ""),
      );
  const feedUrlsProbed: string[] = [];
  const result = (status: keyof typeof RECOMMENDATIONS, feedUrl?: string): TriageResult => ({
    site: root,
    sourceUrl: source.url,
    name: source.name,
    status,
    siteCheck: alive.reason,
    recommendation: RECOMMENDATIONS[status],
    discoveredFeedUrl: feedUrl,
    discoveredWebsite: feedUrl ? root : undefined,
    diagnostics: buildAliveDiagnostics(alive, productPages, feedUrlsProbed),
  });

  for (const page of productPages) {
    for (const feedUrl of buildFeedUrls(page)) {
      if (feedUrl === source.url) continue;
      if (shouldStop()) return result("incomplete");
      feedUrlsProbed.push(feedUrl);
      const probe = await probeFeedCandidate(feedUrl);
      if (probe.ok) return result("recommend_add", feedUrl);
    }
  }
  return result("manual_review");
}

const NEVER_STOP = (): boolean => false;

// The site did not pass the home-page check: dead, or blocked from our check.
function failedCheckResult(source: FeedSource, root: string, check: SiteCheckResult): TriageResult {
  const dead = check.verdict === "dead";
  return {
    site: root,
    sourceUrl: source.url,
    name: source.name,
    status: dead ? "recommend_deletion" : "manual_review",
    siteCheck: check.reason,
    recommendation: dead
      ? `Site appears dead (${check.reason}). Recommend deletion.`
      : `Site did not show its home page (${check.reason}). Manual review needed.`,
    diagnostics: {
      siteAlive: false,
      rootStatus: check.rootStatus,
      rootFinalHost: check.rootFinalHost,
      productPagesProbed: [],
      feedUrlsProbed: [],
    },
  };
}

export async function triageFailedFeed(
  source: FeedSource,
  shouldStop: () => boolean = NEVER_STOP,
): Promise<TriageResult> {
  const root = rootOf(source);
  if (!root) {
    return {
      site: source.website || source.url,
      sourceUrl: source.url,
      name: source.name,
      status: "recommend_deletion",
      siteCheck: "bad_url",
      recommendation: "Source has no parseable root URL.",
      diagnostics: { siteAlive: false, productPagesProbed: [], feedUrlsProbed: [] },
    };
  }

  const check = await checkSite(root);
  if (check.verdict !== "alive") return failedCheckResult(source, root, check);
  return probeForWorkingFeed(source, root, check, shouldStop);
}

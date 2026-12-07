import { parseFeed } from "./feedParser";
import { CoffeeEntry } from "./types";
import { isMerchandise } from "./heuristics";
import { FEED_TIMEOUT_MS } from "./constants";
import { logger } from "./logger";

export type ValidationReason =
  | "ok"
  | "fetch_failed"
  | "http_error"
  | "empty_body"
  | "not_feed"
  | "no_entries"
  | "merch_only";

export interface FeedValidationResult {
  ok: boolean;
  reason: ValidationReason;
  status?: number;
  entryCount: number;
  coffeeEntryCount: number;
  looksLikeCoffee: boolean;
}

interface FetchedBody {
  ok: boolean;
  status: number;
  body: string;
}

// One timeout covers the headers and the body, as in feedFetcher's fetchOne,
// so a feed that passes here can also be read by the daily refresh. A network
// error, a timeout or a broken body is a failure of this URL, not of the caller.
// feedDiscovery uses it too.
export async function fetchBody(url: string): Promise<FetchedBody | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "User-Agent": "CoffeeRadar/1.0",
        Accept: "application/atom+xml, application/rss+xml, application/xml, text/xml, text/html",
      },
      redirect: "follow",
    });
    if (!res.ok) return { ok: false, status: res.status, body: "" };
    return { ok: true, status: res.status, body: await res.text() };
  } catch (err) {
    logger.warn("fetchBody: fetch failed", { url, err });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// True when the body starts like an RSS, Atom or RDF feed, so a web page at a
// feed address (a closed store's password page, for example) is not read as an
// empty feed.
export function looksLikeFeed(body: string): boolean {
  const sample = body.trimStart().slice(0, 5000).toLowerCase();
  return sample.includes("<rss") || sample.includes("<feed") || sample.includes("<rdf");
}

// An entry the site would show as a coffee: not merchandise by the feed's own
// tags, nor by its title.
export function isCoffeeEntry(entry: CoffeeEntry): boolean {
  return !entry.isMerch && !isMerchandise(entry.coffee, "", []);
}

/**
 * Deeply validate a feed URL: confirm it returns a parseable feed with at
 * least one non-merch coffee entry. The repair runner uses it to decide whether
 * a failed feed works again and whether a found replacement is good enough.
 */
export async function validateFeedUrl(url: string): Promise<FeedValidationResult> {
  const base: Omit<FeedValidationResult, "ok" | "reason"> = {
    entryCount: 0,
    coffeeEntryCount: 0,
    looksLikeCoffee: false,
  };

  const res = await fetchBody(url);
  if (!res) return { ...base, ok: false, reason: "fetch_failed" };
  if (!res.ok) return { ...base, ok: false, reason: "http_error", status: res.status };

  const body = res.body.trim();
  if (!body) return { ...base, ok: false, reason: "empty_body", status: res.status };

  if (!looksLikeFeed(body)) return { ...base, ok: false, reason: "not_feed", status: res.status };

  const entries = parseFeed(body, "validator", url);
  if (entries.length === 0) {
    return { ...base, ok: false, reason: "no_entries", status: res.status };
  }

  const coffeeEntries = entries.filter(isCoffeeEntry);
  const looksLikeCoffee = coffeeEntries.length > 0;

  if (!looksLikeCoffee) {
    return {
      ...base,
      ok: false,
      reason: "merch_only",
      status: res.status,
      entryCount: entries.length,
      coffeeEntryCount: 0,
    };
  }

  return {
    ok: true,
    reason: "ok",
    status: res.status,
    entryCount: entries.length,
    coffeeEntryCount: coffeeEntries.length,
    looksLikeCoffee: true,
  };
}

import { CoffeeEntry, FeedPreview } from "./types";
import { fetchBody, isCoffeeEntry, looksLikeFeed } from "./feedValidator";
import { parseFeed } from "./feedParser";
import { FEED_TIMEOUT_MS } from "./constants";

export const PREVIEW_LIMIT = 5;

export type FeedPreviewResult = { ok: true; preview: FeedPreview } | { ok: false; error: string };

// Dates are ISO text, so text order is time order; entries with no date go last.
function newestFirst(a: CoffeeEntry, b: CoffeeEntry): number {
  return b.date.localeCompare(a.date);
}

/**
 * The newest coffees in a suggested feed, with their dates, so the owner can
 * judge it before approving it. The daily refresh adds only coffees from the
 * last RELEASE_WINDOW_DAYS; the dates let the owner see which ones those are.
 * The fetch, body included, ends within FEED_TIMEOUT_MS. A feed that cannot be
 * read is a result for the owner, not a thrown error.
 */
export async function previewFeed(url: string): Promise<FeedPreviewResult> {
  const res = await fetchBody(url);
  if (!res) return { ok: false, error: `The feed did not answer within ${FEED_TIMEOUT_MS / 1000} seconds, or the connection failed.` };
  if (!res.ok) return { ok: false, error: `The feed answered with an error (HTTP ${res.status}).` };
  if (!looksLikeFeed(res.body)) return { ok: false, error: "This address did not return a feed. It may have moved or closed." };
  const coffees = parseFeed(res.body, "preview", url).filter(isCoffeeEntry).sort(newestFirst);
  const items = coffees.slice(0, PREVIEW_LIMIT).map((e) => ({ coffee: e.coffee, date: e.date, price: e.price }));
  return { ok: true, preview: { total: coffees.length, items } };
}

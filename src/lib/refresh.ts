import { ensureDbInit, upsertCoffees, saveFeedHealth, saveFeedResults, cleanOldData } from "./db";
import { fetchAllFeeds } from "./feedFetcher";
import { runAvailabilityChecks } from "./availability";
import { AVAILABILITY_BUDGET_MS } from "./constants";

export interface RefreshSummary {
  ok: true;
  inserted: number;
  healthy: number;
  failed: number;
  total: number;
  cleanedFeedResults: number;
  cleanedDuplicateCoffees: number;
  // Product pages checked, and how many of those coffees are not for sale.
  checked: number;
  unavailable: number;
}

// One full refresh: fetch every enabled feed, store coffees and feed health,
// clean up, then check product pages with the time left. Shared by the
// scheduled cron and the owner's Run cron button. The checks run last, so a
// failure there cannot stop the feed results from being saved.
export async function runRefresh(now: () => number = Date.now): Promise<RefreshSummary> {
  const started = now();
  await ensureDbInit();
  const { coffees, healthy, failed, total, feedResults } = await fetchAllFeeds();
  await upsertCoffees(coffees);
  await saveFeedHealth(healthy, failed, total);
  await saveFeedResults(feedResults);
  const cleaned = await cleanOldData();
  const availability = await runAvailabilityChecks(now, started + AVAILABILITY_BUDGET_MS);
  return {
    ok: true,
    inserted: coffees.length,
    healthy,
    failed,
    total,
    cleanedFeedResults: cleaned.feedResults,
    cleanedDuplicateCoffees: cleaned.duplicateCoffees,
    checked: availability.checked,
    unavailable: availability.unavailable,
  };
}

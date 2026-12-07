import { initDb, upsertCoffees, saveFeedHealth, saveFeedResults, cleanOldData } from "./db";
import { fetchAllFeeds } from "./feedFetcher";

export interface RefreshSummary {
  ok: true;
  inserted: number;
  healthy: number;
  failed: number;
  total: number;
  cleanedCoffees: number;
  cleanedFeedResults: number;
  cleanedDuplicateCoffees: number;
}

// One full refresh: fetch every enabled feed, store coffees and feed health,
// then clean up. Shared by the scheduled cron and the owner's Run cron button.
export async function runRefresh(): Promise<RefreshSummary> {
  await initDb();
  const { coffees, healthy, failed, total, feedResults } = await fetchAllFeeds();
  await upsertCoffees(coffees);
  await saveFeedHealth(healthy, failed, total);
  await saveFeedResults(feedResults);
  const cleaned = await cleanOldData();
  return {
    ok: true,
    inserted: coffees.length,
    healthy,
    failed,
    total,
    cleanedCoffees: cleaned.coffees,
    cleanedFeedResults: cleaned.feedResults,
    cleanedDuplicateCoffees: cleaned.duplicateCoffees,
  };
}

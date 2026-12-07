import { describe, it, expect, vi, beforeEach } from "vitest";

const calls: string[] = [];
vi.mock("../db", () => ({
  ensureDbInit: vi.fn(async () => { calls.push("ensureDbInit"); }),
  upsertCoffees: vi.fn(async () => { calls.push("upsertCoffees"); }),
  saveFeedHealth: vi.fn(async () => { calls.push("saveFeedHealth"); }),
  saveFeedResults: vi.fn(async () => { calls.push("saveFeedResults"); }),
  cleanOldData: vi.fn(async () => {
    calls.push("cleanOldData");
    return { feedResults: 2, duplicateCoffees: 3 };
  }),
}));
vi.mock("../feedFetcher", () => ({
  fetchAllFeeds: vi.fn(async () => {
    calls.push("fetchAllFeeds");
    return { coffees: [{ id: "a" }, { id: "b" }], healthy: 4, failed: 1, total: 5, feedResults: [] };
  }),
}));

import { runRefresh } from "../refresh";

describe("runRefresh", () => {
  beforeEach(() => { calls.length = 0; });

  it("fetches, stores, then cleans, in that order", async () => {
    await runRefresh();
    expect(calls).toEqual([
      "ensureDbInit", "fetchAllFeeds", "upsertCoffees", "saveFeedHealth", "saveFeedResults", "cleanOldData",
    ]);
  });

  it("returns the summary the cron route and the owner button display", async () => {
    const summary = await runRefresh();
    expect(summary).toMatchObject({
      ok: true, inserted: 2, healthy: 4, failed: 1, total: 5,
      cleanedFeedResults: 2, cleanedDuplicateCoffees: 3,
    });
  });
});

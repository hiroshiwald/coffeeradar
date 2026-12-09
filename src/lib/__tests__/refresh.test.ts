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
vi.mock("../availability", () => ({
  runAvailabilityChecks: vi.fn(async () => {
    calls.push("runAvailabilityChecks");
    return { checked: 7, unavailable: 2 };
  }),
}));
vi.mock("../feedFetcher", () => ({
  fetchAllFeeds: vi.fn(async () => {
    calls.push("fetchAllFeeds");
    return { coffees: [{ id: "a" }, { id: "b" }], healthy: 4, failed: 1, total: 5, feedResults: [] };
  }),
}));

import { runRefresh } from "../refresh";
import { runAvailabilityChecks } from "../availability";

describe("runRefresh", () => {
  beforeEach(() => { calls.length = 0; });

  it("fetches, stores, cleans, then checks product pages, in that order", async () => {
    await runRefresh();
    expect(calls).toEqual([
      "ensureDbInit", "fetchAllFeeds", "upsertCoffees", "saveFeedHealth", "saveFeedResults", "cleanOldData",
      "runAvailabilityChecks",
    ]);
  });

  it("gives the checks a deadline 40 seconds after the refresh started", async () => {
    // Each call is one second later, so a deadline taken after the feeds fails.
    let calls = 0;
    await runRefresh(() => {
      calls += 1;
      return calls * 1_000;
    });
    expect(vi.mocked(runAvailabilityChecks).mock.calls.at(-1)?.[1]).toBe(41_000);
  });

  it("returns the summary the cron route and the owner button display", async () => {
    const summary = await runRefresh();
    expect(summary).toMatchObject({
      ok: true, inserted: 2, healthy: 4, failed: 1, total: 5,
      cleanedFeedResults: 2, cleanedDuplicateCoffees: 3, checked: 7, unavailable: 2,
    });
  });
});

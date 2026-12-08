import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FeedSource } from "../types";
import type { FeedSuggestionRow } from "../db";
import type { TriageResult } from "../feedTriage";
import type { RepairInputs, RepairOptions } from "../feedRepair";

const mocks = vi.hoisted(() => ({
  triageFailedFeed: vi.fn(),
  validateFeedUrl: vi.fn(),
  listMasterSources: vi.fn(),
  getSourceHealth: vi.fn(),
  getSourceFailures: vi.fn(),
  addOrUpdateMasterSource: vi.fn(),
  removeMasterSource: vi.fn(),
  listFeedSuggestions: vi.fn(),
  upsertFeedSuggestion: vi.fn(),
  deleteFeedSuggestion: vi.fn(),
  saveFeedResults: vi.fn(),
}));

vi.mock("../feedTriage", () => ({ triageFailedFeed: mocks.triageFailedFeed }));
vi.mock("../feedValidator", () => ({ validateFeedUrl: mocks.validateFeedUrl }));
vi.mock("../sourceStore", () => ({
  listMasterSources: mocks.listMasterSources,
  getSourceHealth: mocks.getSourceHealth,
  getSourceFailures: mocks.getSourceFailures,
  addOrUpdateMasterSource: mocks.addOrUpdateMasterSource,
  removeMasterSource: mocks.removeMasterSource,
}));
vi.mock("../db", () => ({
  ensureDbInit: vi.fn(async () => {}),
  hasTurso: () => true,
  listFeedSuggestions: mocks.listFeedSuggestions,
  upsertFeedSuggestion: mocks.upsertFeedSuggestion,
  deleteFeedSuggestion: mocks.deleteFeedSuggestion,
  saveFeedResults: mocks.saveFeedResults,
}));

import { decideRepair, selectCandidates, runRepair, undoAutoReplace, FEED_REPAIR_BUDGET_MS } from "../feedRepair";

const OLD = "https://roaster.example/collections/coffee.atom";
const NEW = "https://roaster.example/collections/all.atom";
const SOURCE: FeedSource = { name: "Roaster", url: OLD, website: "https://roaster.example", enabled: true };

// A clock the tests move forward inside mocked triage calls.
const clock = { t: 0 };
function opts(over: Partial<RepairOptions> = {}): RepairOptions {
  return { autoApply: true, minFailures: 1, now: () => clock.t, deadline: 35_000, ...over };
}

function row(sourceUrl: string, reason: string, checkedAt = "2026-12-01 00:00:00", suggestedFeedUrl: string | null = null): FeedSuggestionRow {
  return { sourceUrl, suggestedFeedUrl, suggestedWebsite: null, preflightOk: false, reason, siteCheck: null, checkedAt };
}

// A dead verdict comes with its evidence; every other result had a working home page.
function triage(status: TriageResult["status"], discoveredFeedUrl?: string): TriageResult {
  const siteCheck = status === "recommend_deletion" ? "dns_not_found" : "ok";
  return {
    site: SOURCE.website, sourceUrl: OLD, name: SOURCE.name, status, siteCheck,
    recommendation: "", discoveredFeedUrl, diagnostics: {} as TriageResult["diagnostics"],
  };
}

// The given sources, all failed with the given streak; validation passes only for okUrls.
function setUpStore(failures: number, okUrls: string[], suggestions: FeedSuggestionRow[] = [], sources = [SOURCE]) {
  mocks.listMasterSources.mockResolvedValue(sources);
  mocks.getSourceHealth.mockResolvedValue(Object.fromEntries(sources.map((s) => [s.url, "error"])));
  mocks.getSourceFailures.mockResolvedValue(
    Object.fromEntries(sources.map((s) => [s.url, { reason: "http_404", count: failures }])),
  );
  mocks.listFeedSuggestions.mockResolvedValue(suggestions);
  mocks.validateFeedUrl.mockImplementation(async (url: string) => ({ ok: okUrls.includes(url) }));
}

function inputs(over: Partial<RepairInputs>): RepairInputs {
  return { triage: "manual_review", candidateValid: false, failures: 9, autoApply: true, prevReason: null, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  clock.t = 0;
  for (const fn of [mocks.addOrUpdateMasterSource, mocks.removeMasterSource, mocks.upsertFeedSuggestion,
    mocks.deleteFeedSuggestion, mocks.saveFeedResults]) {
    fn.mockResolvedValue(undefined);
  }
});

describe("decideRepair", () => {
  it("keeps an unfinished triage as incomplete", () => {
    expect(decideRepair(inputs({ triage: "incomplete" }))).toBe("incomplete");
  });

  it("sends a replacement that fails validation to manual review", () => {
    expect(decideRepair(inputs({ triage: "recommend_add", candidateValid: false }))).toBe("manual_review");
  });

  it("replaces automatically only with autoApply and at least 3 failures", () => {
    const add = { triage: "recommend_add" as const, candidateValid: true };
    expect(decideRepair(inputs({ ...add, failures: 3 }))).toBe("auto_replaced");
    expect(decideRepair(inputs({ ...add, failures: 2 }))).toBe("recommend_add");
    expect(decideRepair(inputs({ ...add, failures: 10, autoApply: false }))).toBe("recommend_add");
  });

  it("turns off a site only when it looked dead on this check and the one before, after 7 failures", () => {
    const dead = { triage: "recommend_deletion" as const, prevReason: "site_dead" };
    expect(decideRepair(inputs({ ...dead, failures: 7 }))).toBe("auto_disabled");
    expect(decideRepair(inputs({ ...dead, failures: 6 }))).toBe("site_dead");
    expect(decideRepair(inputs({ ...dead, failures: 10, autoApply: false }))).toBe("site_dead");
    expect(decideRepair(inputs({ ...dead, failures: 8, prevReason: "manual_review" }))).toBe("site_dead");
    expect(decideRepair(inputs({ ...dead, failures: 8, prevReason: null }))).toBe("site_dead");
  });

  it("sends a live site without a feed to manual review", () => {
    expect(decideRepair(inputs({ triage: "manual_review" }))).toBe("manual_review");
  });
});

describe("selectCandidates", () => {
  const a: FeedSource = { name: "A", url: "https://a.example/feed", website: "https://a.example" };
  const b: FeedSource = { name: "B", url: "https://b.example/feed", website: "https://b.example" };
  const c: FeedSource = { name: "C", url: "https://c.example/feed", website: "https://c.example" };
  const allFailed = { [a.url]: "error", [b.url]: "error", [c.url]: "error" };

  it("keeps only enabled sources whose last run failed", () => {
    const health = { [a.url]: "error", [b.url]: "ok", [c.url]: "error" };
    const sources = [a, b, { ...c, enabled: false }];
    expect(selectCandidates(sources, health, {}, [], 1).map((x) => x.source.url)).toEqual([a.url]);
  });

  it.each(["auto_replaced", "owner_kept", "auto_disabled"])("skips a feed with a %s card", (reason) => {
    const picked = selectCandidates([a, b], allFailed, {}, [row(a.url, reason)], 1);
    expect(picked.map((x) => x.source.url)).toEqual([b.url]);
  });

  it("counts a missing or pre-streak failure record as 1 failure", () => {
    const failures = { [a.url]: { reason: "http_404", count: 0 } };
    const picked = selectCandidates([a, b], allFailed, failures, [], 1);
    expect(picked.map((x) => x.failures)).toEqual([1, 1]);
  });

  it("drops feeds below the failure threshold", () => {
    const failures = { [a.url]: { reason: "timeout", count: 2 }, [b.url]: { reason: "timeout", count: 3 } };
    expect(selectCandidates([a, b], allFailed, failures, [], 3).map((x) => x.source.url)).toEqual([b.url]);
  });

  it("puts never-checked feeds first, then the least recently checked, with each card's reason", () => {
    const rows = [row(a.url, "manual_review", "2026-12-05 00:00:00"), row(b.url, "site_dead", "2026-12-01 00:00:00")];
    const picked = selectCandidates([a, b, c], allFailed, {}, rows, 1);
    expect(picked.map((x) => [x.source.url, x.checkedAt, x.prevReason])).toEqual([
      [c.url, "", null],
      [b.url, "2026-12-01 00:00:00", "site_dead"],
      [a.url, "2026-12-05 00:00:00", "manual_review"],
    ]);
  });

  it("takes the offered feed only from a recommend_add card", () => {
    const rows = [row(a.url, "recommend_add", "2026-12-01 00:00:00", NEW), row(b.url, "site_dead", "2026-12-01 00:00:00", OLD)];
    const picked = selectCandidates([a, b], allFailed, {}, rows, 1);
    expect(picked.map((x) => [x.source.url, x.prevFeedUrl])).toEqual([[a.url, NEW], [b.url, null]]);
  });
});

describe("runRepair outcomes", () => {
  it("marks a feed that works again as healthy and clears its card", async () => {
    setUpStore(5, [OLD]);
    const run = await runRepair(opts());
    expect(run.outcomes).toEqual([{ sourceUrl: OLD, name: "Roaster", action: "recovered" }]);
    expect(mocks.saveFeedResults).toHaveBeenCalledWith([{ url: OLD, status: "ok" }]);
    expect(mocks.deleteFeedSuggestion).toHaveBeenCalledWith(OLD);
    expect(mocks.triageFailedFeed).not.toHaveBeenCalled();
  });

  it("replaces the feed automatically, writing the Undo card first", async () => {
    setUpStore(3, [NEW]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_add", NEW));
    const run = await runRepair(opts({ minFailures: 3 }));
    expect(run.outcomes[0].action).toBe("auto_replaced");
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({
      sourceUrl: NEW, suggestedFeedUrl: OLD, suggestedWebsite: SOURCE.website, preflightOk: true, reason: "auto_replaced",
    });
    expect(mocks.addOrUpdateMasterSource).toHaveBeenCalledWith({
      name: "Roaster", url: NEW, website: SOURCE.website, enabled: true,
    });
    expect(mocks.removeMasterSource).toHaveBeenCalledWith(OLD);
    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0];
    expect(order(mocks.upsertFeedSuggestion)).toBeLessThan(order(mocks.addOrUpdateMasterSource));
    expect(order(mocks.addOrUpdateMasterSource)).toBeLessThan(order(mocks.removeMasterSource));
  });

  it("does not replace with a found feed that fails validation", async () => {
    setUpStore(5, []);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_add", NEW));
    const run = await runRepair(opts({ minFailures: 3 }));
    expect(run.outcomes[0].action).toBe("manual_review");
    expect(mocks.validateFeedUrl).toHaveBeenCalledWith(NEW);
    expect(mocks.addOrUpdateMasterSource).not.toHaveBeenCalled();
    expect(mocks.removeMasterSource).not.toHaveBeenCalled();
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({
      sourceUrl: OLD, suggestedFeedUrl: null, preflightOk: false, reason: "manual_review", siteCheck: "ok",
    });
  });

  it("only suggests the replacement when autoApply is off", async () => {
    setUpStore(9, [NEW]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_add", NEW));
    await runRepair(opts({ autoApply: false }));
    expect(mocks.addOrUpdateMasterSource).not.toHaveBeenCalled();
    expect(mocks.removeMasterSource).not.toHaveBeenCalled();
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({
      sourceUrl: OLD, suggestedFeedUrl: NEW, preflightOk: true, reason: "recommend_add", siteCheck: "ok",
    });
  });

  it("turns off a dead site after 7 failures when the previous check also found it dead", async () => {
    setUpStore(7, [], [row(OLD, "site_dead")]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_deletion"));
    await runRepair(opts({ minFailures: 3 }));
    expect(mocks.addOrUpdateMasterSource).toHaveBeenCalledWith({ ...SOURCE, enabled: false });
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({
      sourceUrl: OLD, suggestedFeedUrl: null, preflightOk: false, reason: "auto_disabled", siteCheck: "dns_not_found",
    });
    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0];
    expect(order(mocks.upsertFeedSuggestion)).toBeLessThan(order(mocks.addOrUpdateMasterSource));
  });

  it("leaves a dead site on when the hands-off card cannot be written", async () => {
    setUpStore(7, [], [row(OLD, "site_dead")]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_deletion"));
    mocks.upsertFeedSuggestion.mockRejectedValue(new Error("db down"));
    await expect(runRepair(opts({ minFailures: 3 }))).rejects.toThrow("db down");
    expect(mocks.addOrUpdateMasterSource).not.toHaveBeenCalled();
  });

  it("only flags a dead site on its first dead check, even after 7 failures", async () => {
    setUpStore(8, [], [row(OLD, "manual_review")]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_deletion"));
    await runRepair(opts({ minFailures: 3 }));
    expect(mocks.addOrUpdateMasterSource).not.toHaveBeenCalled();
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith(expect.objectContaining({ reason: "site_dead" }));
  });

  it("fails the run when saving a result fails", async () => {
    setUpStore(3, []);
    mocks.triageFailedFeed.mockResolvedValue(triage("manual_review"));
    mocks.upsertFeedSuggestion.mockRejectedValue(new Error("db down"));
    await expect(runRepair(opts())).rejects.toThrow("db down");
  });
});

describe("runRepair replacement targets", () => {
  const twin: FeedSource = { name: "Roaster (old WooCommerce feed)", url: "https://roaster.example/feed/", website: SOURCE.website };

  it("lets only one of two failed feeds take the same replacement", async () => {
    setUpStore(3, [NEW], [], [SOURCE, twin]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_add", NEW));
    const run = await runRepair(opts({ minFailures: 3 }));
    expect(run.outcomes.map((o) => o.action).sort()).toEqual(["auto_replaced", "recommend_add"]);
    expect(mocks.addOrUpdateMasterSource).toHaveBeenCalledTimes(1);
  });

  it("does not replace onto a URL that is already a source", async () => {
    const healthy: FeedSource = { name: "Roaster (new feed)", url: NEW, website: SOURCE.website };
    setUpStore(3, [NEW], [], [SOURCE]);
    mocks.listMasterSources.mockResolvedValue([SOURCE, healthy]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_add", NEW));
    const run = await runRepair(opts({ minFailures: 3 }));
    expect(run.outcomes).toEqual([expect.objectContaining({ action: "recommend_add", newUrl: NEW })]);
    expect(mocks.addOrUpdateMasterSource).not.toHaveBeenCalled();
    expect(mocks.removeMasterSource).not.toHaveBeenCalled();
  });
});

describe("runRepair time limits", () => {
  it("gives a feed that runs out of its own time a manual-review card", async () => {
    setUpStore(3, []);
    mocks.triageFailedFeed.mockImplementation(async (_source: FeedSource, stop: () => boolean) => {
      clock.t += FEED_REPAIR_BUDGET_MS + 1;
      return triage(stop() ? "incomplete" : "manual_review");
    });
    const run = await runRepair(opts({ deadline: 35_000 }));
    expect(run.outcomes[0].action).toBe("manual_review");
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith(expect.objectContaining({ reason: "manual_review" }));
  });

  it("keeps an earlier find when a feed runs out of its own time and the find still validates", async () => {
    setUpStore(3, [NEW], [row(OLD, "recommend_add", "2026-12-01 00:00:00", NEW)]);
    mocks.triageFailedFeed.mockImplementation(async (_source: FeedSource, stop: () => boolean) => {
      clock.t += FEED_REPAIR_BUDGET_MS + 1;
      return triage(stop() ? "incomplete" : "manual_review");
    });
    const run = await runRepair(opts({ autoApply: false }));
    expect(run.outcomes[0]).toEqual(expect.objectContaining({ action: "recommend_add", newUrl: NEW }));
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({
      sourceUrl: OLD, suggestedFeedUrl: NEW, preflightOk: true, reason: "recommend_add", siteCheck: "ok",
    });
  });

  it("asks for manual review when the earlier find no longer validates", async () => {
    setUpStore(3, [], [row(OLD, "recommend_add", "2026-12-01 00:00:00", NEW)]);
    mocks.triageFailedFeed.mockImplementation(async (_source: FeedSource, stop: () => boolean) => {
      clock.t += FEED_REPAIR_BUDGET_MS + 1;
      return triage(stop() ? "incomplete" : "manual_review");
    });
    const run = await runRepair(opts({ autoApply: false }));
    expect(run.outcomes[0].action).toBe("manual_review");
    expect(mocks.validateFeedUrl).toHaveBeenCalledWith(NEW);
  });

  it("writes nothing for a feed cut off by the run's deadline", async () => {
    setUpStore(3, []);
    mocks.triageFailedFeed.mockImplementation(async (_source: FeedSource, stop: () => boolean) => {
      clock.t += 36_000;
      return triage(stop() ? "incomplete" : "manual_review");
    });
    const run = await runRepair(opts({ deadline: 35_000 }));
    expect(run.outcomes[0].action).toBe("incomplete");
    expect(run.notYetChecked).toBe(1);
    expect(mocks.upsertFeedSuggestion).not.toHaveBeenCalled();
    expect(mocks.deleteFeedSuggestion).not.toHaveBeenCalled();
  });

  it("starts no checks after the deadline but still reports the total", async () => {
    setUpStore(3, []);
    clock.t = 40_000;
    const run = await runRepair(opts({ deadline: 35_000 }));
    expect(run).toEqual({ total: 1, outcomes: [], notYetChecked: 1 });
    expect(mocks.validateFeedUrl).not.toHaveBeenCalled();
  });

  it("does not count feeds that already have a card as not yet checked", async () => {
    setUpStore(3, [], [row(OLD, "manual_review")]);
    clock.t = 40_000;
    expect((await runRepair(opts({ deadline: 35_000 }))).notYetChecked).toBe(0);
  });
});

describe("undoAutoReplace", () => {
  it("restores the original feed, writing the hands-off card first", async () => {
    await undoAutoReplace({ currentUrl: NEW, originalUrl: OLD, name: "Roaster", website: SOURCE.website });
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({ sourceUrl: OLD, preflightOk: false, reason: "owner_kept" });
    expect(mocks.addOrUpdateMasterSource).toHaveBeenCalledWith({
      name: "Roaster", url: OLD, website: SOURCE.website, enabled: true,
    });
    expect(mocks.removeMasterSource).toHaveBeenCalledWith(NEW);
    expect(mocks.deleteFeedSuggestion).toHaveBeenCalledWith(NEW);
    expect(mocks.upsertFeedSuggestion.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.addOrUpdateMasterSource.mock.invocationCallOrder[0]);
  });
});

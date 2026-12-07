import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FeedSource } from "../types";
import type { FeedSuggestionRow } from "../db";
import type { TriageResult } from "../feedTriage";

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

import { decideRepair, selectCandidates, runRepair, undoAutoReplace } from "../feedRepair";

const OLD = "https://roaster.example/collections/coffee.atom";
const NEW = "https://roaster.example/collections/all.atom";
const SOURCE: FeedSource = { name: "Roaster", url: OLD, website: "https://roaster.example", enabled: true };
const NEVER = () => false;

function row(sourceUrl: string, reason: string, checkedAt = "2026-12-01 00:00:00"): FeedSuggestionRow {
  return { sourceUrl, suggestedFeedUrl: null, suggestedWebsite: null, preflightOk: false, reason, checkedAt };
}

function triage(status: TriageResult["status"], discoveredFeedUrl?: string): TriageResult {
  return {
    site: SOURCE.website, sourceUrl: OLD, name: SOURCE.name, status,
    recommendation: "", discoveredFeedUrl, diagnostics: {} as TriageResult["diagnostics"],
  };
}

// One failed source with the given streak; validation passes only for okUrls.
function setUpStore(failures: number, okUrls: string[], suggestions: FeedSuggestionRow[] = []) {
  mocks.listMasterSources.mockResolvedValue([SOURCE]);
  mocks.getSourceHealth.mockResolvedValue({ [OLD]: "error" });
  mocks.getSourceFailures.mockResolvedValue({ [OLD]: { reason: "http_404", count: failures } });
  mocks.listFeedSuggestions.mockResolvedValue(suggestions);
  mocks.validateFeedUrl.mockImplementation(async (url: string) => ({ ok: okUrls.includes(url) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of [mocks.addOrUpdateMasterSource, mocks.removeMasterSource, mocks.upsertFeedSuggestion,
    mocks.deleteFeedSuggestion, mocks.saveFeedResults]) {
    fn.mockResolvedValue(undefined);
  }
});

describe("decideRepair", () => {
  it("keeps an unfinished triage as incomplete", () => {
    expect(decideRepair("incomplete", false, 9, true)).toBe("incomplete");
  });

  it("sends a replacement that fails validation to manual review", () => {
    expect(decideRepair("recommend_add", false, 9, true)).toBe("manual_review");
  });

  it("replaces automatically only with autoApply and at least 3 failures", () => {
    expect(decideRepair("recommend_add", true, 3, true)).toBe("auto_replaced");
    expect(decideRepair("recommend_add", true, 2, true)).toBe("recommend_add");
    expect(decideRepair("recommend_add", true, 10, false)).toBe("recommend_add");
  });

  it("turns off a dead site only with autoApply and at least 7 failures", () => {
    expect(decideRepair("recommend_deletion", false, 7, true)).toBe("auto_disabled");
    expect(decideRepair("recommend_deletion", false, 6, true)).toBe("site_dead");
    expect(decideRepair("recommend_deletion", false, 10, false)).toBe("site_dead");
  });

  it("sends a live site without a feed to manual review", () => {
    expect(decideRepair("manual_review", false, 9, true)).toBe("manual_review");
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

  it("puts never-checked feeds first, then the least recently checked", () => {
    const rows = [row(a.url, "manual_review", "2026-12-05 00:00:00"), row(b.url, "site_dead", "2026-12-01 00:00:00")];
    const picked = selectCandidates([a, b, c], allFailed, {}, rows, 1);
    expect(picked.map((x) => x.source.url)).toEqual([c.url, b.url, a.url]);
  });
});

describe("runRepair", () => {
  it("marks a feed that works again as healthy and clears its card", async () => {
    setUpStore(5, [OLD]);
    const run = await runRepair({ autoApply: true, minFailures: 1, shouldStop: NEVER });
    expect(run.outcomes).toEqual([{ sourceUrl: OLD, name: "Roaster", action: "recovered" }]);
    expect(mocks.saveFeedResults).toHaveBeenCalledWith([{ url: OLD, status: "ok" }]);
    expect(mocks.deleteFeedSuggestion).toHaveBeenCalledWith(OLD);
    expect(mocks.triageFailedFeed).not.toHaveBeenCalled();
  });

  it("replaces the feed automatically and keeps the original for Undo", async () => {
    setUpStore(3, [NEW]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_add", NEW));
    const run = await runRepair({ autoApply: true, minFailures: 3, shouldStop: NEVER });
    expect(run.outcomes[0].action).toBe("auto_replaced");
    expect(mocks.addOrUpdateMasterSource).toHaveBeenCalledWith({
      name: "Roaster", url: NEW, website: SOURCE.website, enabled: true,
    });
    expect(mocks.removeMasterSource).toHaveBeenCalledWith(OLD);
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({
      sourceUrl: NEW, suggestedFeedUrl: OLD, suggestedWebsite: SOURCE.website, preflightOk: true, reason: "auto_replaced",
    });
  });

  it("only suggests the replacement when autoApply is off", async () => {
    setUpStore(9, [NEW]);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_add", NEW));
    await runRepair({ autoApply: false, minFailures: 1, shouldStop: NEVER });
    expect(mocks.addOrUpdateMasterSource).not.toHaveBeenCalled();
    expect(mocks.removeMasterSource).not.toHaveBeenCalled();
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({
      sourceUrl: OLD, suggestedFeedUrl: NEW, preflightOk: true, reason: "recommend_add",
    });
  });

  it("turns off a dead site after 7 failures and leaves a card", async () => {
    setUpStore(7, []);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_deletion"));
    await runRepair({ autoApply: true, minFailures: 3, shouldStop: NEVER });
    expect(mocks.addOrUpdateMasterSource).toHaveBeenCalledWith({ ...SOURCE, enabled: false });
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({
      sourceUrl: OLD, suggestedFeedUrl: null, preflightOk: false, reason: "auto_disabled",
    });
  });

  it("only flags a dead site before 7 failures", async () => {
    setUpStore(4, []);
    mocks.triageFailedFeed.mockResolvedValue(triage("recommend_deletion"));
    await runRepair({ autoApply: true, minFailures: 3, shouldStop: NEVER });
    expect(mocks.addOrUpdateMasterSource).not.toHaveBeenCalled();
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith(expect.objectContaining({ reason: "site_dead" }));
  });

  it("writes nothing for a triage cut short by the time budget", async () => {
    setUpStore(3, []);
    mocks.triageFailedFeed.mockResolvedValue(triage("incomplete"));
    const run = await runRepair({ autoApply: true, minFailures: 1, shouldStop: NEVER });
    expect(run.outcomes[0].action).toBe("incomplete");
    expect(mocks.upsertFeedSuggestion).not.toHaveBeenCalled();
    expect(mocks.deleteFeedSuggestion).not.toHaveBeenCalled();
  });

  it("starts no checks once shouldStop is true but still reports the total", async () => {
    setUpStore(3, []);
    const run = await runRepair({ autoApply: true, minFailures: 1, shouldStop: () => true });
    expect(run).toEqual({ total: 1, outcomes: [] });
    expect(mocks.validateFeedUrl).not.toHaveBeenCalled();
  });

  it("fails the run when saving a result fails", async () => {
    setUpStore(3, []);
    mocks.triageFailedFeed.mockResolvedValue(triage("manual_review"));
    mocks.upsertFeedSuggestion.mockRejectedValue(new Error("db down"));
    await expect(runRepair({ autoApply: true, minFailures: 1, shouldStop: NEVER })).rejects.toThrow("db down");
  });
});

describe("undoAutoReplace", () => {
  it("restores the original feed and turns automatic repair off for it", async () => {
    await undoAutoReplace({ currentUrl: NEW, originalUrl: OLD, name: "Roaster", website: SOURCE.website });
    expect(mocks.addOrUpdateMasterSource).toHaveBeenCalledWith({
      name: "Roaster", url: OLD, website: SOURCE.website, enabled: true,
    });
    expect(mocks.removeMasterSource).toHaveBeenCalledWith(NEW);
    expect(mocks.deleteFeedSuggestion).toHaveBeenCalledWith(NEW);
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({ sourceUrl: OLD, preflightOk: false, reason: "owner_kept" });
  });
});

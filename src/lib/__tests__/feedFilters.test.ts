import { describe, it, expect } from "vitest";
import { describeFailure, describeRepairRun } from "../feedFilters";
import type { RepairOutcome } from "../types";

describe("describeFailure", () => {
  it("names an HTTP status and a streak", () => {
    expect(describeFailure({ reason: "http_404", count: 3 })).toBe("HTTP 404, 3 runs in a row");
  });

  it("uses plain labels for known reasons and a single run", () => {
    expect(describeFailure({ reason: "timeout", count: 1 })).toBe("Timed out, 1 run");
    expect(describeFailure({ reason: "zero_entries", count: 2 })).toBe("Feed has no entries, 2 runs in a row");
  });

  it("says so when a failure predates reason tracking", () => {
    expect(describeFailure({ reason: "unknown", count: 0 })).toBe("Failed before reasons were recorded");
  });
});

describe("describeRepairRun", () => {
  const outcome = (action: RepairOutcome["action"]): RepairOutcome => ({ sourceUrl: "https://a.example/feed", name: "A", action });

  it("says when there is nothing to check", () => {
    expect(describeRepairRun({ total: 0, outcomes: [], notYetChecked: 0 })).toBe("No failed feeds to check.");
  });

  it("counts each result and leaves out empty groups", () => {
    const outcomes = [outcome("recovered"), outcome("recommend_add"), outcome("recommend_add"), outcome("site_dead")];
    expect(describeRepairRun({ total: 4, outcomes, notYetChecked: 0 })).toBe(
      "Checked 4 of 4 failed feeds: 1 work again, 2 have a replacement to approve, 1 look dead.",
    );
  });

  it("does not count unfinished checks and says how many were never checked", () => {
    const outcomes = [outcome("manual_review"), outcome("incomplete")];
    expect(describeRepairRun({ total: 5, outcomes, notYetChecked: 3 })).toBe(
      "Checked 1 of 5 failed feeds: 1 need manual review. 3 not checked yet. Click again to continue.",
    );
  });

  it("says the rest were checked before when every feed has a check", () => {
    const outcomes = [outcome("site_dead")];
    expect(describeRepairRun({ total: 3, outcomes, notYetChecked: 0 })).toBe(
      "Checked 1 of 3 failed feeds: 1 look dead. The rest were checked on an earlier run. Click again to recheck them.",
    );
  });
});

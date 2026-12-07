import { describe, it, expect } from "vitest";
import { describeFailure } from "../feedFilters";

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

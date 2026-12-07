import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  runRepair: vi.fn(),
  undoAutoReplace: vi.fn(),
  hasTurso: vi.fn(),
  listFeedSuggestions: vi.fn(),
}));
vi.mock("@/lib/feedRepair", () => ({
  runRepair: mocks.runRepair,
  undoAutoReplace: mocks.undoAutoReplace,
  REPAIR_BUDGET_MS: 35_000,
}));
vi.mock("@/lib/db", () => ({
  hasTurso: mocks.hasTurso,
  listFeedSuggestions: mocks.listFeedSuggestions,
  deleteFeedSuggestion: vi.fn(),
}));
vi.mock("@/lib/sourceStore", () => ({
  listMasterSources: vi.fn(async () => []),
  getSourceHealth: vi.fn(async () => ({})),
  getSourceFailures: vi.fn(async () => ({})),
  addOrUpdateMasterSource: vi.fn(),
  removeMasterSource: vi.fn(),
  toggleMasterSource: vi.fn(),
}));
vi.mock("@/lib/feedDiscovery", () => ({ discoverFeedFromStoreUrl: vi.fn() }));

import { POST } from "@/app/api/admin/sources/route";

function post(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/admin/sources", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hasTurso.mockReturnValue(true);
  mocks.listFeedSuggestions.mockResolvedValue([]);
  mocks.runRepair.mockResolvedValue({ total: 0, outcomes: [], notYetChecked: 0 });
});

describe("POST /api/admin/sources rescan_failed", () => {
  it("only suggests fixes and stops starting feeds after the time budget", async () => {
    const res = await POST(post({ action: "rescan_failed" }));
    expect(res.status).toBe(200);
    const opts = mocks.runRepair.mock.calls[0][0];
    expect(opts).toMatchObject({ autoApply: false, minFailures: 1 });
    expect(opts.deadline - opts.now()).toBeGreaterThan(30_000);
    expect(opts.deadline).toBeLessThan(Infinity);
  });

  it("checks every failed feed when there is no database to record progress", async () => {
    mocks.hasTurso.mockReturnValue(false);
    await POST(post({ action: "rescan_failed" }));
    expect(mocks.runRepair.mock.calls[0][0].deadline).toBe(Infinity);
  });

  it("answers a failed run with a JSON error", async () => {
    mocks.runRepair.mockRejectedValue(new Error("db down"));
    const res = await POST(post({ action: "rescan_failed" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Rescan failed: db down" });
  });
});

describe("POST /api/admin/sources undo_auto_replace", () => {
  const valid = {
    action: "undo_auto_replace",
    currentUrl: "https://a.example/collections/all.atom",
    originalUrl: "https://a.example/collections/coffee.atom",
    name: "A",
    website: "https://a.example",
  };

  it("restores the original feed", async () => {
    const res = await POST(post(valid));
    expect(res.status).toBe(200);
    expect(mocks.undoAutoReplace).toHaveBeenCalledWith({
      currentUrl: valid.currentUrl, originalUrl: valid.originalUrl, name: "A", website: valid.website,
    });
  });

  it.each([
    { originalUrl: "not a url" },
    { currentUrl: "" },
    { name: " " },
    { website: undefined },
    { currentUrl: "https://a.example/collections/coffee.atom" },
  ])("rejects %j with 400 and changes nothing", async (override) => {
    const res = await POST(post({ ...valid, ...override }));
    expect(res.status).toBe(400);
    expect(mocks.undoAutoReplace).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  runRepair: vi.fn(),
  undoAutoReplace: vi.fn(),
  hasTurso: vi.fn(),
  listFeedSuggestions: vi.fn(),
  deleteFeedSuggestion: vi.fn(),
  upsertFeedSuggestion: vi.fn(),
  previewFeed: vi.fn(),
  listMasterSources: vi.fn(),
  editMasterSource: vi.fn(),
}));
vi.mock("@/lib/feedRepair", () => ({
  runRepair: mocks.runRepair,
  undoAutoReplace: mocks.undoAutoReplace,
  REPAIR_BUDGET_MS: 35_000,
}));
vi.mock("@/lib/db", () => ({
  hasTurso: mocks.hasTurso,
  listFeedSuggestions: mocks.listFeedSuggestions,
  deleteFeedSuggestion: mocks.deleteFeedSuggestion,
  upsertFeedSuggestion: mocks.upsertFeedSuggestion,
}));
vi.mock("@/lib/sourceStore", () => ({
  listMasterSources: mocks.listMasterSources,
  editMasterSource: mocks.editMasterSource,
  getSourceHealth: vi.fn(async () => ({})),
  getSourceFailures: vi.fn(async () => ({})),
  addOrUpdateMasterSource: vi.fn(),
  removeMasterSource: vi.fn(),
  toggleMasterSource: vi.fn(),
}));
vi.mock("@/lib/feedDiscovery", () => ({ discoverFeedFromStoreUrl: vi.fn() }));
vi.mock("@/lib/feedPreview", () => ({ previewFeed: mocks.previewFeed }));

import { POST } from "@/app/api/admin/sources/route";

function post(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/admin/sources", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hasTurso.mockReturnValue(true);
  mocks.listFeedSuggestions.mockResolvedValue([]);
  mocks.listMasterSources.mockResolvedValue([]);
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

describe("POST /api/admin/sources preview_feed", () => {
  const FEED = "https://a.example/collections/all.atom";
  const card = (reason: string) => ({
    sourceUrl: "https://a.example/old.atom", suggestedFeedUrl: FEED, suggestedWebsite: null,
    preflightOk: true, reason, siteCheck: "ok", checkedAt: "2026-12-07 00:00:00",
  });

  it("returns the newest coffees of a feed that a recommend_add card offers", async () => {
    mocks.listFeedSuggestions.mockResolvedValue([card("recommend_add")]);
    const preview = { total: 1, items: [{ coffee: "Kenya", date: "2026-12-06T00:00:00.000Z", price: "$22.00" }] };
    mocks.previewFeed.mockResolvedValue({ ok: true, preview });
    const res = await POST(post({ action: "preview_feed", url: FEED }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ preview });
    expect(mocks.previewFeed).toHaveBeenCalledWith(FEED);
  });

  it.each([
    ["no card offers it", []],
    ["the card is not a recommend_add card", [card("manual_review")]],
    ["the recommend_add card offers a different feed", [{ ...card("recommend_add"), suggestedFeedUrl: "https://other.example/feed.atom" }]],
  ])("refuses a feed when %s, without fetching it", async (_name, cards) => {
    mocks.listFeedSuggestions.mockResolvedValue(cards);
    const res = await POST(post({ action: "preview_feed", url: FEED }));
    expect(res.status).toBe(404);
    expect(mocks.previewFeed).not.toHaveBeenCalled();
  });

  it("rejects an invalid URL with 400", async () => {
    const res = await POST(post({ action: "preview_feed", url: "not a url" }));
    expect(res.status).toBe(400);
    expect(mocks.previewFeed).not.toHaveBeenCalled();
  });

  it("answers a feed that cannot be read with 502 and the reason", async () => {
    mocks.listFeedSuggestions.mockResolvedValue([card("recommend_add")]);
    mocks.previewFeed.mockResolvedValue({ ok: false, error: "The feed answered with an error (HTTP 404)." });
    const res = await POST(post({ action: "preview_feed", url: FEED }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "The feed answered with an error (HTTP 404)." });
  });
});

describe("POST /api/admin/sources edit", () => {
  const OLD = "https://ilse.example/collections/all.atom";
  const NEW = "https://ilse.example/collections/all-products.atom";
  const listing = { name: "ILSE", url: OLD, website: "https://ilse.example", enabled: false };
  const valid = { action: "edit", oldUrl: OLD, newUrl: NEW, name: "ILSE Coffee", website: "https://ilse.example/shop" };

  beforeEach(() => {
    mocks.listMasterSources.mockResolvedValue([listing]);
    mocks.editMasterSource.mockImplementation(async (_oldUrl: string, edited: object) => [{ ...edited, enabled: false }]);
  });

  it("changes the listing in place and deletes the card about the old feed", async () => {
    const res = await POST(post(valid));
    expect(res.status).toBe(200);
    expect(mocks.editMasterSource).toHaveBeenCalledWith(OLD, { name: "ILSE Coffee", url: NEW, website: "https://ilse.example/shop" });
    expect(mocks.deleteFeedSuggestion).toHaveBeenCalledWith(OLD);
  });

  it("keeps the card when the feed URL stays the same", async () => {
    const res = await POST(post({ ...valid, newUrl: OLD }));
    expect(res.status).toBe(200);
    expect(mocks.deleteFeedSuggestion).not.toHaveBeenCalled();
  });

  it.each([undefined, ""])("uses the feed URL as the website when the website is %j", async (website) => {
    const res = await POST(post({ ...valid, website }));
    expect(res.status).toBe(200);
    expect(mocks.editMasterSource).toHaveBeenCalledWith(OLD, { name: "ILSE Coffee", url: NEW, website: NEW });
  });

  it("deletes a card that a removed listing left at the new URL", async () => {
    mocks.listFeedSuggestions.mockResolvedValue([{ sourceUrl: NEW, suggestedFeedUrl: null, reason: "owner_kept" }]);
    await POST(post(valid));
    expect(mocks.deleteFeedSuggestion).toHaveBeenCalledWith(NEW);
    expect(mocks.upsertFeedSuggestion).not.toHaveBeenCalled();
  });

  it("treats a move back to the original of an automatic replacement as an Undo, hands-off card first", async () => {
    mocks.listFeedSuggestions.mockResolvedValue([{ sourceUrl: OLD, suggestedFeedUrl: NEW, reason: "auto_replaced" }]);
    const res = await POST(post(valid));
    expect(res.status).toBe(200);
    expect(mocks.upsertFeedSuggestion).toHaveBeenCalledWith({ sourceUrl: NEW, preflightOk: false, reason: "owner_kept" });
    expect(mocks.upsertFeedSuggestion.mock.invocationCallOrder[0]).toBeLessThan(mocks.editMasterSource.mock.invocationCallOrder[0]);
    expect(mocks.deleteFeedSuggestion).not.toHaveBeenCalledWith(NEW);
    expect(mocks.deleteFeedSuggestion).toHaveBeenCalledWith(OLD);
  });

  it("answers 404 when the listing is removed between the check and the write", async () => {
    mocks.editMasterSource.mockResolvedValue([]);
    const res = await POST(post(valid));
    expect(res.status).toBe(404);
    expect(mocks.deleteFeedSuggestion).not.toHaveBeenCalledWith(OLD);
  });

  it("refuses a listing that no longer exists with 404", async () => {
    mocks.listMasterSources.mockResolvedValue([]);
    const res = await POST(post(valid));
    expect(res.status).toBe(404);
    expect(mocks.editMasterSource).not.toHaveBeenCalled();
  });

  it("refuses a feed URL that another listing uses with 409", async () => {
    mocks.listMasterSources.mockResolvedValue([listing, { ...listing, name: "Other", url: NEW }]);
    const res = await POST(post(valid));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Another listing already uses this feed URL." });
    expect(mocks.editMasterSource).not.toHaveBeenCalled();
  });

  it.each([
    { oldUrl: "not a url" },
    { newUrl: "" },
    { name: " " },
    { website: "not a url" },
  ])("rejects %j with 400 and changes nothing", async (override) => {
    const res = await POST(post({ ...valid, ...override }));
    expect(res.status).toBe(400);
    expect(mocks.editMasterSource).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/sources remove", () => {
  it("deletes the removed listing's card, so a later listing at that URL does not get it", async () => {
    const url = "https://a.example/collections/all.atom";
    const res = await POST(post({ action: "remove", url }));
    expect(res.status).toBe(200);
    expect(mocks.deleteFeedSuggestion).toHaveBeenCalledWith(url);
  });
});

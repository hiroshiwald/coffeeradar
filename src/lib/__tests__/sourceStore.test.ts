import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock db module so the store runs without libSQL. The init memo itself is
// tested in dbInit.test.ts.
vi.mock("../db", () => {
  return {
    hasTurso: vi.fn(() => true),
    ensureDbInit: vi.fn(async () => {}),
    getFeedSources: vi.fn(async () => []),
    getFeedResults: vi.fn(async () => ({ "http://a.com/feed": "ok" })),
    upsertFeedSource: vi.fn(async () => {}),
    removeFeedSource: vi.fn(async () => {}),
    toggleFeedSource: vi.fn(async () => {}),
    updateFeedSource: vi.fn(async () => {}),
  };
});

vi.mock("../../../data/sources.json", () => ({
  default: [
    { name: "Test Roaster", url: "http://test.com/feed", website: "http://test.com" },
  ],
}));

import * as db from "../db";
import {
  __resetSourceStoreForTests,
  addOrUpdateMasterSource,
  editMasterSource,
  getSourceHealth,
  listEnabledMasterSources,
  listMasterSources,
  removeMasterSource,
  setSourceHealth,
  toggleMasterSource,
} from "../sourceStore";

beforeEach(() => {
  __resetSourceStoreForTests();
  vi.mocked(db.hasTurso).mockReturnValue(true);
  vi.mocked(db.ensureDbInit).mockClear();
  vi.mocked(db.getFeedResults).mockClear();
});

describe("sourceStore with Turso", () => {
  it("initializes the database before it reads", async () => {
    await listMasterSources();
    expect(db.ensureDbInit).toHaveBeenCalledTimes(1);
  });

  it("edits a listing through the database", async () => {
    const edited = { name: "A", url: "http://a.com/new.atom", website: "http://a.com" };
    await editMasterSource("http://a.com/feed", edited);
    expect(db.updateFeedSource).toHaveBeenCalledWith("http://a.com/feed", edited);
  });
});

describe("sourceStore in-memory path (no Turso)", () => {
  beforeEach(() => {
    vi.mocked(db.hasTurso).mockReturnValue(false);
  });

  it("returns sources loaded from disk", async () => {
    const sources = await listMasterSources();
    expect(sources).toEqual([
      { name: "Test Roaster", url: "http://test.com/feed", website: "http://test.com", enabled: true },
    ]);
  });

  it("filters enabled sources", async () => {
    await addOrUpdateMasterSource({
      name: "Disabled", url: "http://disabled.com/feed", website: "http://disabled.com", enabled: false,
    });
    const enabled = await listEnabledMasterSources();
    expect(enabled.every((s) => s.enabled !== false)).toBe(true);
  });

  it("adds, toggles, and removes sources", async () => {
    const afterAdd = await addOrUpdateMasterSource({
      name: "New", url: "http://new.com/feed", website: "http://new.com", enabled: true,
    });
    expect(afterAdd.find((s) => s.url === "http://new.com/feed")).toBeTruthy();

    const afterToggle = await toggleMasterSource("http://new.com/feed");
    expect(afterToggle.find((s) => s.url === "http://new.com/feed")!.enabled).toBe(false);

    const afterRemove = await removeMasterSource("http://new.com/feed");
    expect(afterRemove.find((s) => s.url === "http://new.com/feed")).toBeUndefined();
  });

  it("edits a listing in place and keeps it off when it was off", async () => {
    await toggleMasterSource("http://test.com/feed");
    const after = await editMasterSource("http://test.com/feed", {
      name: "Renamed", url: "http://test.com/new.atom", website: "http://test.com/shop",
    });
    expect(after).toEqual([
      { name: "Renamed", url: "http://test.com/new.atom", website: "http://test.com/shop", enabled: false },
    ]);
  });

  it("returns empty health by default", async () => {
    const health = await getSourceHealth();
    expect(health).toEqual({});
  });

  it("persists health via setSourceHealth / getSourceHealth", async () => {
    await setSourceHealth({ "http://test.com/feed": "ok" });
    const health = await getSourceHealth();
    expect(health).toEqual({ "http://test.com/feed": "ok" });
  });
});

describe("sourceStore health with Turso", () => {
  it("delegates getSourceHealth to getFeedResults", async () => {
    const health = await getSourceHealth();
    expect(db.getFeedResults).toHaveBeenCalledTimes(1);
    expect(health).toEqual({ "http://a.com/feed": "ok" });
  });

  it("setSourceHealth is a no-op with Turso", async () => {
    await setSourceHealth({ "http://x.com/feed": "error" });
    const health = await getSourceHealth();
    expect(health).toEqual({ "http://a.com/feed": "ok" });
  });
});

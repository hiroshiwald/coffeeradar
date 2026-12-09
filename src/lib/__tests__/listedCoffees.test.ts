import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { createClient } from "@libsql/client";
import type { CoffeeEntry } from "../types";

// Runs the real statements against a SQLite file, as retention.test.ts does.
vi.mock("@libsql/client/web", async () => await import("@libsql/client"));

const dir = mkdtempSync(path.join(tmpdir(), "coffeeradar-listed-"));
const url = `file:${path.join(dir, "test.db")}`;
vi.stubEnv("TURSO_DATABASE_URL", url);

const {
  initDb, upsertCoffees, upsertFeedSource, removeFeedSource, toggleFeedSource, updateFeedSource,
  getCoffees, getFeedSources, listCoffeesToCheck, cleanOldData, saveFeedResults, getFeedHttpMeta,
} = await import("../db");

const KEPT = { name: "Kept Roasters", url: "https://kept.example/collections/all.atom", website: "https://kept.example" };
const GONE = { name: "Gone Roasters", url: "https://gone.example/collections/all.atom", website: "https://gone.example" };
const SPACED = { name: " Spaced Roasters ", url: "https://spaced.example/collections/all.atom", website: "https://spaced.example" };

function coffee(id: string, roaster: string, daysOld: number, link = `https://shop.example/products/${id}`): CoffeeEntry {
  return {
    id, roaster, coffee: `Coffee ${id}`, type: "Single Origin", process: "Washed", tastingNotes: [],
    price: "$20", date: new Date(Date.now() - daysOld * 24 * 60 * 60 * 1000).toISOString(),
    link, imageUrl: "", isMerch: false,
  };
}

async function shownIds(): Promise<string[]> {
  return (await getCoffees()).map((c) => c.id).sort();
}

async function storedCount(): Promise<number> {
  const raw = createClient({ url });
  try {
    const res = await raw.execute("SELECT COUNT(*) AS n FROM coffees");
    return Number(res.rows[0].n);
  } finally {
    raw.close();
  }
}

beforeAll(async () => {
  await initDb();
  await upsertFeedSource(KEPT);
  await upsertFeedSource(GONE);
  await upsertFeedSource(SPACED);
  // Stored out of date order, so the check order cannot come from insert order.
  await upsertCoffees([
    coffee("old-lot", KEPT.name, 6),
    coffee("case-lot", " kept roasters ", 3),
    coffee("gone-lot", GONE.name, 2),
    coffee("new-lot", KEPT.name, 1),
    coffee("spaced-lot", "Spaced Roasters", 4),
  ]);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("coffees of listed roasters", () => {
  it("matches a listing's name ignoring ASCII case and outer spaces on either side", async () => {
    expect(await shownIds()).toEqual(["case-lot", "gone-lot", "new-lot", "old-lot", "spaced-lot"]);
  });

  it("checks never-checked coffees newest release first", async () => {
    expect((await listCoffeesToCheck()).map((c) => c.id)).toEqual(["new-lot", "gone-lot", "case-lot", "spaced-lot", "old-lot"]);
  });

  it("takes a removed listing's coffees off the site and out of the checks, and keeps the rows", async () => {
    await removeFeedSource(GONE.url);
    expect(await shownIds()).toEqual(["case-lot", "new-lot", "old-lot", "spaced-lot"]);
    expect((await listCoffeesToCheck()).map((c) => c.id)).not.toContain("gone-lot");
    expect(await storedCount()).toBe(5);
  });

  it("takes a turned-off listing's coffees off the site until it is on again", async () => {
    await toggleFeedSource(KEPT.url);
    expect(await shownIds()).toEqual(["spaced-lot"]);
    await toggleFeedSource(KEPT.url);
    expect(await shownIds()).toEqual(["case-lot", "new-lot", "old-lot", "spaced-lot"]);
  });

  it("edits a listing in place: new feed URL and website, same coffees, on/off kept", async () => {
    await toggleFeedSource(KEPT.url);
    const newUrl = "https://kept.example/collections/all-products.atom";
    await updateFeedSource(KEPT.url, { name: KEPT.name, url: newUrl, website: "https://kept.example/shop" });
    const kept = (await getFeedSources()).filter((s) => s.name === KEPT.name);
    expect(kept).toEqual([{ name: KEPT.name, url: newUrl, website: "https://kept.example/shop", enabled: false }]);
    await toggleFeedSource(newUrl);
    expect(await shownIds()).toEqual(["case-lot", "new-lot", "old-lot", "spaced-lot"]);
  });

  it("keeps a product shown when one of two listings that carry it is removed after a cleanup", async () => {
    const twinOld = { name: "ISLE Coffee", url: "https://isle.example/collections/all.atom", website: "https://isle.example" };
    const twinNew = { name: "Isle", url: "https://isle.example/collections/all-products.atom", website: "https://isle.example" };
    await upsertFeedSource(twinOld);
    await upsertFeedSource(twinNew);
    const link = "https://isle.example/products/kanzu";
    // The old listing's copy is stored last, so a cleanup that keeps one copy per product keeps it.
    await upsertCoffees([coffee("twin-new", twinNew.name, 2, link), { ...coffee("twin-old", twinOld.name, 2, link), coffee: "Coffee twin-new" }]);
    await cleanOldData();
    await removeFeedSource(twinOld.url);
    const shown = await shownIds();
    expect(shown).toContain("twin-new");
    expect(shown).not.toContain("twin-old");
  });
});

describe("conditional-fetch validators after a listing write", () => {
  const FEED = "https://etag.example/collections/all.atom";

  async function storeValidators(feedUrl: string): Promise<void> {
    await saveFeedResults([{ url: feedUrl, status: "ok", etag: '"abc"', lastModified: "Mon, 07 Dec 2026 10:00:00 GMT" }]);
    expect((await getFeedHttpMeta())[feedUrl]).toEqual({ etag: '"abc"', lastModified: "Mon, 07 Dec 2026 10:00:00 GMT" });
  }

  it("forgets them when a listing is added or renamed at that URL", async () => {
    await upsertFeedSource({ name: "Etag Roasters", url: FEED, website: "https://etag.example" });
    await storeValidators(FEED);
    await upsertFeedSource({ name: "Etag Roasters Renamed", url: FEED, website: "https://etag.example" });
    expect((await getFeedHttpMeta())[FEED]).toBeUndefined();
  });

  it("forgets them for the listing's URL after an edit", async () => {
    await storeValidators(FEED);
    await updateFeedSource(FEED, { name: "Etag", url: FEED, website: "https://etag.example" });
    expect((await getFeedHttpMeta())[FEED]).toBeUndefined();
  });
});

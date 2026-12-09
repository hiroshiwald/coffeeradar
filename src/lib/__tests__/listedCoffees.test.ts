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
  getCoffees, getFeedSources, listCoffeesToCheck,
} = await import("../db");

const KEPT = { name: "Kept Roasters", url: "https://kept.example/collections/all.atom", website: "https://kept.example" };
const GONE = { name: "Gone Roasters", url: "https://gone.example/collections/all.atom", website: "https://gone.example" };

function coffee(id: string, roaster: string, daysOld: number): CoffeeEntry {
  return {
    id, roaster, coffee: `Coffee ${id}`, type: "Single Origin", process: "Washed", tastingNotes: [],
    price: "$20", date: new Date(Date.now() - daysOld * 24 * 60 * 60 * 1000).toISOString(),
    link: `https://shop.example/products/${id}`, imageUrl: "", isMerch: false,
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
  // Inserted oldest first, so the check order cannot come from insert order.
  await upsertCoffees([
    coffee("old-lot", KEPT.name, 6),
    coffee("case-lot", " kept roasters ", 3),
    coffee("gone-lot", GONE.name, 2),
    coffee("new-lot", KEPT.name, 1),
  ]);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("coffees of listed roasters", () => {
  it("matches a listing's name whatever its case and outer spaces", async () => {
    expect(await shownIds()).toEqual(["case-lot", "gone-lot", "new-lot", "old-lot"]);
  });

  it("checks never-checked coffees newest release first", async () => {
    expect((await listCoffeesToCheck()).map((c) => c.id)).toEqual(["new-lot", "gone-lot", "case-lot", "old-lot"]);
  });

  it("takes a removed listing's coffees off the site and out of the checks, and keeps the rows", async () => {
    await removeFeedSource(GONE.url);
    expect(await shownIds()).toEqual(["case-lot", "new-lot", "old-lot"]);
    expect((await listCoffeesToCheck()).map((c) => c.id)).not.toContain("gone-lot");
    expect(await storedCount()).toBe(4);
  });

  it("takes a turned-off listing's coffees off the site until it is on again", async () => {
    await toggleFeedSource(KEPT.url);
    expect(await shownIds()).toEqual([]);
    await toggleFeedSource(KEPT.url);
    expect(await shownIds()).toEqual(["case-lot", "new-lot", "old-lot"]);
  });

  it("edits a listing in place: new feed URL and website, same coffees, on/off kept", async () => {
    await toggleFeedSource(KEPT.url);
    const newUrl = "https://kept.example/collections/all-products.atom";
    await updateFeedSource(KEPT.url, { name: KEPT.name, url: newUrl, website: "https://kept.example/shop" });
    const kept = (await getFeedSources()).filter((s) => s.name === KEPT.name);
    expect(kept).toEqual([{ name: KEPT.name, url: newUrl, website: "https://kept.example/shop", enabled: false }]);
    await toggleFeedSource(newUrl);
    expect(await shownIds()).toEqual(["case-lot", "new-lot", "old-lot"]);
  });
});

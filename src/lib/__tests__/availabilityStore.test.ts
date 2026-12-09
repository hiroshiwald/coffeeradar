import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { createClient } from "@libsql/client";
import type { CoffeeEntry } from "../types";

// Runs the real statements against a SQLite file, as retention.test.ts does.
vi.mock("@libsql/client/web", async () => await import("@libsql/client"));

const dir = mkdtempSync(path.join(tmpdir(), "coffeeradar-availability-"));
const url = `file:${path.join(dir, "test.db")}`;
vi.stubEnv("TURSO_DATABASE_URL", url);

const { initDb, upsertCoffees, upsertFeedSource, getCoffees, listCoffeesToCheck, saveAvailability } = await import("../db");

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function coffee(id: string, date: string, isMerch = false): CoffeeEntry {
  return {
    id, roaster: "Availability Roasters", coffee: `Coffee ${id}`, type: "Single Origin", process: "Washed",
    tastingNotes: [], price: "$20", date, link: `https://ilse.example/products/${id}`, imageUrl: "", isMerch,
  };
}

async function shownIds(): Promise<string[]> {
  return (await getCoffees()).map((c) => c.id).sort();
}

async function unavailableAt(id: string): Promise<string | null> {
  const db = createClient({ url });
  try {
    const res = await db.execute({ sql: "SELECT unavailable_at FROM coffees WHERE id = ?", args: [id] });
    const value = res.rows[0].unavailable_at;
    return value === null ? null : String(value);
  } finally {
    db.close();
  }
}

beforeAll(async () => {
  await initDb();
  // Not a seed name, so the site shows these coffees only through this listing.
  await upsertFeedSource({ name: "Availability Roasters", url: "https://ilse.example/collections/all.atom", website: "https://ilse.example" });
  await upsertCoffees([
    coffee("kivanga", daysAgo(3)),
    coffee("kainamui", daysAgo(5)),
    coffee("tote-bag", daysAgo(5), true),
    coffee("old", daysAgo(40)),
  ]);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("coffee availability in the database", () => {
  it("lists coffees in the window to check, never checked first, without merchandise", async () => {
    await saveAvailability([{ id: "kivanga", availability: "unknown" }]);
    expect((await listCoffeesToCheck()).map((c) => c.id)).toEqual(["kainamui", "kivanga"]);
  });

  it("hides a coffee the store does not sell and keeps the row", async () => {
    await saveAvailability([{ id: "kivanga", availability: "unavailable" }]);
    expect(await shownIds()).toEqual(["kainamui", "tote-bag"]);
    expect(await unavailableAt("kivanga")).toMatch(/^20\d\d-\d\d-\d\dT/);
  });

  it("keeps the first time it was seen not for sale, and an unknown check changes nothing", async () => {
    const first = await unavailableAt("kivanga");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await saveAvailability([{ id: "kivanga", availability: "unavailable" }]);
    await saveAvailability([{ id: "kivanga", availability: "unknown" }]);
    expect(await unavailableAt("kivanga")).toBe(first);
  });

  it("still checks a hidden coffee, and shows it again when it is back in stock", async () => {
    expect((await listCoffeesToCheck()).map((c) => c.id)).toContain("kivanga");
    await saveAvailability([{ id: "kivanga", availability: "available" }]);
    expect(await shownIds()).toEqual(["kainamui", "kivanga", "tote-bag"]);
  });

  it("is not undone by the next refresh storing the same coffee", async () => {
    await saveAvailability([{ id: "kainamui", availability: "unavailable" }]);
    await upsertCoffees([coffee("kainamui", daysAgo(5))]);
    expect(await shownIds()).not.toContain("kainamui");
  });
});

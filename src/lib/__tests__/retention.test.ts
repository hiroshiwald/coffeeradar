import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { createClient } from "@libsql/client";
import type { CoffeeEntry } from "../types";

// db.ts talks to Turso through the HTTP-only web client. Swap in the Node
// client so the real statements run against a SQLite file.
vi.mock("@libsql/client/web", async () => await import("@libsql/client"));

const dir = mkdtempSync(path.join(tmpdir(), "coffeeradar-retention-"));
const url = `file:${path.join(dir, "test.db")}`;
vi.stubEnv("TURSO_DATABASE_URL", url);

const { initDb, upsertCoffees, upsertFeedSource, cleanOldData, getCoffees } = await import("../db");

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

// Midnight UTC on the day the window starts: up to 24 hours outside the window,
// but on the same calendar day as the cutoff.
function startOfCutoffDay(): string {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  cutoff.setUTCHours(0, 0, 0, 0);
  return cutoff.toISOString();
}

function coffee(id: string, name: string, date: string, link = `https://x.coffee/p/${id}`): CoffeeEntry {
  return {
    id, roaster: "X Coffee", coffee: name, type: "Single Origin", process: "Washed",
    tastingNotes: [], price: "$20", date, link, imageUrl: "", isMerch: false,
  };
}

async function storedIds(): Promise<string[]> {
  const raw = createClient({ url });
  const res = await raw.execute(`SELECT id FROM coffees ORDER BY id`);
  raw.close();
  return res.rows.map((r) => String(r.id));
}

describe("coffee retention and display window", () => {
  beforeAll(async () => {
    await initDb();
    await upsertFeedSource({ name: "X Coffee", url: "https://x.coffee/collections/all.atom", website: "https://x.coffee" });
    await upsertCoffees([
      coffee("recent", "Kenya Kiriga", daysAgo(10)),
      coffee("edge-in", "Colombia Wilder", daysAgo(29)),
      coffee("edge-out", "Burundi Kayanza", startOfCutoffDay()),
      coffee("old", "Ethiopia Guji", daysAgo(40)),
      coffee("ancient", "Brazil Cerrado", daysAgo(400)),
      coffee("non-iso", "Peru Cajamarca", "Mon, 01 Dec 2025 10:00:00 GMT"),
    ]);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps every stored coffee through cleanup, whatever its age", async () => {
    await cleanOldData();
    expect(await storedIds()).toEqual(["ancient", "edge-in", "edge-out", "non-iso", "old", "recent"]);
  });

  it("shows only coffees released in the last 30 days, newest first", async () => {
    const shown = (await getCoffees()).map((c) => c.id);
    expect(shown).toEqual(["recent", "edge-in"]);
  });

  it("still removes a second copy of the same coffee", async () => {
    const date = daysAgo(5);
    const link = "https://x.coffee/p/dup";
    await upsertCoffees([coffee("dup-old-id", "Rwanda Huye", date, link), coffee("dup-new-id", "Rwanda Huye", date, link)]);
    const cleaned = await cleanOldData();
    expect(cleaned.duplicateCoffees).toBe(1);
    expect((await storedIds()).filter((id) => id.startsWith("dup"))).toEqual(["dup-new-id"]);
  });
});

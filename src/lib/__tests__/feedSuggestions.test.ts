import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { createClient } from "@libsql/client";

// Run the real statements against a SQLite file (see retention.test.ts).
vi.mock("@libsql/client/web", async () => await import("@libsql/client"));

const dir = mkdtempSync(path.join(tmpdir(), "coffeeradar-feed-suggestions-"));
const url = `file:${path.join(dir, "test.db")}`;
vi.stubEnv("TURSO_DATABASE_URL", url);

const { initDb, listFeedSuggestions, upsertFeedSuggestion } = await import("../db");

const OLD_DEAD = "https://old-dead.example/feed";
const OLD_REVIEW = "https://old-review.example/feed";
const NEW_DEAD = "https://new-dead.example/feed";

// The table and cards as they were before site_check was stored.
async function createOldTable(): Promise<void> {
  const raw = createClient({ url });
  await raw.execute(`CREATE TABLE feed_suggestions (
    source_url TEXT PRIMARY KEY, suggested_feed_url TEXT, suggested_website TEXT,
    preflight_ok INTEGER NOT NULL DEFAULT 0, reason TEXT, checked_at TEXT DEFAULT (datetime('now')))`);
  await raw.execute({ sql: `INSERT INTO feed_suggestions (source_url, reason) VALUES (?, 'site_dead'), (?, 'manual_review')`, args: [OLD_DEAD, OLD_REVIEW] });
  raw.close();
}

describe("feed_suggestions site_check", () => {
  beforeAll(async () => {
    await createOldTable();
    await initDb();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("removes dead cards that have no recorded reason and keeps the other cards", async () => {
    const cards = await listFeedSuggestions();
    expect(cards.map((c) => c.sourceUrl)).toEqual([OLD_REVIEW]);
    expect(cards[0].siteCheck).toBeNull();
  });

  it("stores the reason and keeps a dead card that has one", async () => {
    await upsertFeedSuggestion({ sourceUrl: NEW_DEAD, preflightOk: false, reason: "site_dead", siteCheck: "dns_not_found" });
    await initDb();
    const card = (await listFeedSuggestions()).find((c) => c.sourceUrl === NEW_DEAD);
    expect(card).toMatchObject({ reason: "site_dead", siteCheck: "dns_not_found" });
  });
});

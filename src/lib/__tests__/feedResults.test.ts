import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { createClient } from "@libsql/client";

// Run the real statements against a SQLite file (see retention.test.ts).
vi.mock("@libsql/client/web", async () => await import("@libsql/client"));

const dir = mkdtempSync(path.join(tmpdir(), "coffeeradar-feed-results-"));
const url = `file:${path.join(dir, "test.db")}`;
vi.stubEnv("TURSO_DATABASE_URL", url);

const { initDb, saveFeedResults, getFeedFailures, getFeedHttpMeta, getFeedResults } = await import("../db");

const FEED = "https://r.com/collections/all.atom";

describe("feed_results failure tracking", () => {
  beforeAll(async () => { await initDb(); });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs the migration twice without error", async () => {
    await expect(initDb()).resolves.toBeUndefined();
  });

  it("counts consecutive failures and keeps the latest reason", async () => {
    await saveFeedResults([{ url: FEED, status: "error", failReason: "timeout" }]);
    await saveFeedResults([{ url: FEED, status: "error", failReason: "http_404" }]);
    expect((await getFeedFailures())[FEED]).toEqual({ reason: "http_404", count: 2 });
  });

  it("resets the streak on success and drops the feed from failures", async () => {
    await saveFeedResults([{ url: FEED, status: "ok", etag: '"v1"' }]);
    expect((await getFeedFailures())[FEED]).toBeUndefined();
    expect((await getFeedResults())[FEED]).toBe("ok");
    const raw = createClient({ url });
    const row = (await raw.execute({ sql: `SELECT fail_count, fail_reason FROM feed_results WHERE url = ?`, args: [FEED] })).rows[0];
    raw.close();
    expect(Number(row.fail_count)).toBe(0);
    expect(row.fail_reason).toBeNull();
  });

  it("keeps the stored ETag when a 304 run sends none", async () => {
    await saveFeedResults([{ url: FEED, status: "ok" }]);
    expect((await getFeedHttpMeta())[FEED]).toEqual({ etag: '"v1"' });
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// A fake database client: counts schema batches and can fail chosen statements.
const client = vi.hoisted(() => ({
  batch: vi.fn(),
  execute: vi.fn(),
}));
vi.mock("@libsql/client/web", () => ({ createClient: () => client }));

async function loadDb() {
  vi.resetModules();
  return await import("../db");
}

function failAlterWith(message: string): void {
  client.execute.mockImplementation(async (sql: string) => {
    if (sql.startsWith("ALTER TABLE")) throw new Error(message);
    return { rows: [{ count: 1 }] };
  });
}

beforeEach(() => {
  vi.stubEnv("TURSO_DATABASE_URL", "http://db.invalid");
  client.batch.mockReset().mockResolvedValue([]);
  client.execute.mockReset().mockResolvedValue({ rows: [{ count: 1 }] });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("migrateSchema", () => {
  it("ignores a column that already exists", async () => {
    failAlterWith("SQLITE_ERROR: duplicate column name: etag");
    const { initDb } = await loadDb();
    await expect(initDb()).resolves.toBeUndefined();
  });

  it("fails loudly on any other ALTER TABLE error", async () => {
    failAlterWith("SQLITE_BUSY: database is locked");
    const { initDb } = await loadDb();
    await expect(initDb()).rejects.toThrow(/database is locked/);
  });
});

describe("ensureDbInit", () => {
  it("runs the schema setup once for parallel callers", async () => {
    const { ensureDbInit } = await loadDb();
    await Promise.all([ensureDbInit(), ensureDbInit(), ensureDbInit()]);
    expect(client.batch).toHaveBeenCalledTimes(1);
  });

  it("retries after a failed setup instead of caching the failure", async () => {
    client.batch.mockRejectedValueOnce(new Error("SERVER_ERROR: HTTP status 502"));
    const { ensureDbInit } = await loadDb();
    await expect(ensureDbInit()).rejects.toThrow(/502/);
    await expect(ensureDbInit()).resolves.toBeUndefined();
    expect(client.batch).toHaveBeenCalledTimes(2);
  });
});

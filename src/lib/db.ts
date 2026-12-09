import { createClient, type Client } from "@libsql/client/web";
import { AvailabilityResult, CoffeeEntry, FeedFailure, FeedSource, SiteUser } from "./types";
import seedSources from "../../data/sources.json";
import { RELEASE_WINDOW_DAYS } from "./constants";

let client: Client | null = null;

function getClient(): Client | null {
  if (client) return client;
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;
  if (!url) return null;
  client = createClient({ url, authToken });
  return client;
}

export function hasTurso(): boolean {
  return !!process.env.TURSO_DATABASE_URL;
}

const SCHEMA_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS coffees (
    id TEXT PRIMARY KEY,
    roaster TEXT NOT NULL,
    coffee TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'Unknown',
    process TEXT DEFAULT '',
    tasting_notes TEXT DEFAULT '[]',
    price TEXT DEFAULT '',
    date TEXT NOT NULL,
    link TEXT DEFAULT '',
    image_url TEXT DEFAULT '',
    is_merch INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_coffees_date ON coffees(date)`,
  `CREATE INDEX IF NOT EXISTS idx_coffees_created_at ON coffees(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_coffees_type ON coffees(type)`,
  `CREATE INDEX IF NOT EXISTS idx_coffees_is_merch ON coffees(is_merch)`,
  `CREATE INDEX IF NOT EXISTS idx_coffees_identity ON coffees(roaster, coffee, link, date)`,
  `CREATE TABLE IF NOT EXISTS feed_health (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    healthy INTEGER DEFAULT 0,
    failed INTEGER DEFAULT 0,
    total INTEGER DEFAULT 0,
    last_refresh TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS feed_results (
    url TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'unknown',
    last_checked TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS feed_sources (
    url TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    website TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_feed_sources_enabled ON feed_sources(enabled)`,
  `CREATE TABLE IF NOT EXISTS feed_suggestions (
    source_url TEXT PRIMARY KEY,
    suggested_feed_url TEXT,
    suggested_website TEXT,
    preflight_ok INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    checked_at TEXT DEFAULT (datetime('now')),
    site_check TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS site_users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS site_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

async function createSchema(db: Client): Promise<void> {
  await db.batch(SCHEMA_DDL);
}

// Columns added after their table first shipped: feed_results got conditional-
// fetch metadata, then why the last fetch failed and how many runs in a row;
// feed_suggestions got what the home-page check found; coffees got when the
// store stopped selling the coffee and when that was last checked.
const ADDED_COLUMNS: Array<[table: string, column: string]> = [
  ["feed_results", "last_modified TEXT"],
  ["feed_results", "etag TEXT"],
  ["feed_results", "fail_reason TEXT"],
  ["feed_results", "fail_count INTEGER NOT NULL DEFAULT 0"],
  ["feed_suggestions", "site_check TEXT"],
  ["coffees", "unavailable_at TEXT"],
  ["coffees", "availability_checked_at TEXT"],
];

// "Site appears dead" cards from before site_check was stored counted any 5xx,
// timeout or offsite redirect as dead, so they are wrong for many live sites,
// and the next dead check would count them for the automatic turn-off. Removing
// them puts those feeds first in the repair queue to be checked again.
const DELETE_UNPROVEN_DEAD_CARDS_SQL =
  "DELETE FROM feed_suggestions WHERE reason = 'site_dead' AND site_check IS NULL";

async function migrateSchema(db: Client): Promise<void> {
  // SQLite has no ADD COLUMN IF NOT EXISTS, so ignore only the error that says
  // the column is already there. Anything else is a real failure.
  for (const [table, column] of ADDED_COLUMNS) {
    try {
      await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column}`);
    } catch (err) {
      if (!/duplicate column/i.test(String(err))) throw err;
    }
  }
  await db.execute(DELETE_UNPROVEN_DEAD_CARDS_SQL);
}

async function seedFeedSources(db: Client): Promise<void> {
  const existing = await db.execute(`SELECT COUNT(*) as count FROM feed_sources`);
  const count = Number(existing.rows[0]?.count ?? 0);
  if (count > 0) return;
  const seeds = (seedSources as FeedSource[]).map((s) => ({
    name: s.name,
    url: s.url,
    website: s.website || s.url,
    enabled: s.enabled !== false,
  }));
  if (seeds.length === 0) return;
  await db.batch(
    seeds.map((s) => ({
      sql: `INSERT OR IGNORE INTO feed_sources (name, url, website, enabled) VALUES (?, ?, ?, ?)`,
      args: [s.name, s.url, s.website, s.enabled ? 1 : 0],
    }))
  );
}

export async function initDb(): Promise<void> {
  const db = getClient();
  if (!db) return;
  await createSchema(db);
  await migrateSchema(db);
  await seedFeedSources(db);
}

// Memoized bootstrap. initDb() is idempotent but costs several round trips, so
// callers that run on every page render use this instead. A failed run clears
// the cache and rethrows, so the next request retries rather than inheriting a
// permanently rejected promise.
let initPromise: Promise<void> | null = null;

export function ensureDbInit(): Promise<void> {
  if (!initPromise) {
    initPromise = initDb().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function getFeedSources(enabledOnly = false): Promise<FeedSource[]> {
  const db = getClient();
  if (!db) return [];
  const where = enabledOnly ? "WHERE enabled = 1" : "";
  const result = await db.execute(`SELECT name, url, website, enabled FROM feed_sources ${where} ORDER BY name ASC`);
  return result.rows.map((row) => ({
    name: String(row.name),
    url: String(row.url),
    website: String(row.website),
    enabled: Number(row.enabled) === 1,
  }));
}

// A listing write can change the name its coffees are stored under, so the
// next refresh must download the feed in full. With the stored ETag or
// Last-Modified the store can answer 304, nothing is stored under the new
// name, and LISTED_SQL hides the rows under the old one.
const FORGET_FEED_VALIDATORS_SQL = `UPDATE feed_results SET etag = NULL, last_modified = NULL WHERE url = ?`;

export async function upsertFeedSource(source: FeedSource): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.batch([
    {
      sql: `INSERT INTO feed_sources (name, url, website, enabled, updated_at)
            VALUES (?, ?, ?, ?, datetime('now'))
            ON CONFLICT(url) DO UPDATE SET
              name=excluded.name,
              website=excluded.website,
              enabled=excluded.enabled,
              updated_at=datetime('now')`,
      args: [source.name, source.url, source.website || source.url, source.enabled === false ? 0 : 1],
    },
    { sql: FORGET_FEED_VALIDATORS_SQL, args: [source.url] },
  ]);
}

// Changes a listing's feed URL, name and website in place. Whether it is on
// does not change.
export async function updateFeedSource(oldUrl: string, source: FeedSource): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.batch([
    {
      sql: `UPDATE feed_sources SET url = ?, name = ?, website = ?, updated_at = datetime('now') WHERE url = ?`,
      args: [source.url, source.name, source.website || source.url, oldUrl],
    },
    { sql: FORGET_FEED_VALIDATORS_SQL, args: [source.url] },
  ]);
}

export async function removeFeedSource(url: string): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.execute({ sql: `DELETE FROM feed_sources WHERE url = ?`, args: [url] });
}

export async function toggleFeedSource(url: string): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.execute({
    sql: `UPDATE feed_sources
          SET enabled = CASE WHEN enabled = 1 THEN 0 ELSE 1 END,
              updated_at = datetime('now')
          WHERE url = ?`,
    args: [url],
  });
}

// Generic chunked batch insert. Splits `rows` into groups of `chunkSize`
// and runs each group as a single libSQL batch. Used by upsertCoffees and
// saveFeedResults so we don't reimplement the chunking loop.
export async function chunkedBatchInsert<T>(
  db: Client,
  sql: string,
  rows: readonly T[],
  toArgs: (row: T) => unknown[],
  chunkSize = 50,
): Promise<void> {
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    await db.batch(chunk.map((row) => ({ sql, args: toArgs(row) as never })));
  }
}

export async function upsertCoffees(entries: CoffeeEntry[]): Promise<void> {
  const db = getClient();
  if (!db || entries.length === 0) return;
  await chunkedBatchInsert(
    db,
    `INSERT INTO coffees (id, roaster, coffee, type, process, tasting_notes, price, date, link, image_url, is_merch)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       roaster = excluded.roaster,
       coffee = excluded.coffee,
       type = excluded.type,
       process = excluded.process,
       tasting_notes = excluded.tasting_notes,
       price = excluded.price,
       date = excluded.date,
       link = excluded.link,
       image_url = excluded.image_url,
       is_merch = excluded.is_merch`,
    entries,
    (e) => [
      e.id,
      e.roaster,
      e.coffee,
      e.type,
      e.process,
      JSON.stringify(e.tastingNotes),
      e.price,
      e.date,
      e.link,
      e.imageUrl,
      e.isMerch ? 1 : 0,
    ],
  );
}

// Coffees released in the window. `date` holds the feed's ISO publish date.
// The LIKE guard keeps out rows from older parser versions whose dates are not
// ISO: compared as text, a date such as "Mon, 01 Dec 2025" sorts above every
// ISO date and would always show. The cutoff uses the stored format
// ("2026-11-07T19:42:11.000Z"). datetime() returns "2026-11-07 19:42:11", and
// "T" sorts above " ", so every row from the cutoff day would pass whatever
// its time.
const IN_WINDOW_SQL = `date LIKE '20__-%'
      AND date >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${RELEASE_WINDOW_DAYS} days')`;

// A coffee belongs to a listing that exists and is on. The roaster column holds
// a copy of the listing's name, so the match is on the name. SQLite's trim()
// and lower() ignore only outer spaces and ASCII letter case, less than
// roasterSummary.joinKey does. A removed or turned-off listing takes its
// coffees off the site, unless another listing that is on has the same name.
// The rows stay.
const LISTED_SQL = `lower(trim(roaster)) IN (SELECT lower(trim(name)) FROM feed_sources WHERE enabled = 1)`;

// Coffees are kept forever; the site shows those released in the window, from
// a listed roaster, that the store has not been seen to stop selling.
export const RECENT_COFFEES_SQL = `
    SELECT * FROM coffees
    WHERE ${IN_WINDOW_SQL}
      AND ${LISTED_SQL}
      AND unavailable_at IS NULL
    ORDER BY date DESC
  `;

// Coffees in the window from a listed roaster, hidden ones included so a
// restock shows again, in the order to check them: never checked first, newest
// release first among those (the top of the home page, and where a store that
// republishes its archive shows up), then the longest unchecked.
// Merchandise is not checked.
const COFFEES_TO_CHECK_SQL = `
    SELECT id, link FROM coffees
    WHERE ${IN_WINDOW_SQL}
      AND ${LISTED_SQL}
      AND is_merch = 0
      AND link LIKE 'http%'
    ORDER BY availability_checked_at IS NOT NULL, availability_checked_at, date DESC
  `;

export async function listCoffeesToCheck(): Promise<Array<{ id: string; link: string }>> {
  const db = getClient();
  if (!db) return [];
  const result = await db.execute(COFFEES_TO_CHECK_SQL);
  return result.rows.map((row) => ({ id: String(row.id), link: String(row.link) }));
}

// unavailable_at keeps the first time the coffee was seen not for sale.
// "unknown" only records that a check ran.
const SAVE_AVAILABILITY_SQL = `
    UPDATE coffees SET
      availability_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      unavailable_at = CASE ?
        WHEN 'unavailable' THEN COALESCE(unavailable_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        WHEN 'available' THEN NULL
        ELSE unavailable_at
      END
    WHERE id = ?
  `;

export async function saveAvailability(results: AvailabilityResult[]): Promise<void> {
  const db = getClient();
  if (!db) return;
  await chunkedBatchInsert(db, SAVE_AVAILABILITY_SQL, results, (r) => [r.availability, r.id]);
}

export async function getCoffees(): Promise<CoffeeEntry[]> {
  const db = getClient();
  if (!db) return [];
  const result = await db.execute(RECENT_COFFEES_SQL);
  return result.rows.map((row) => ({
    id: String(row.id),
    roaster: String(row.roaster),
    coffee: String(row.coffee),
    type: String(row.type) as CoffeeEntry["type"],
    process: String(row.process ?? ""),
    tastingNotes: JSON.parse(String(row.tasting_notes ?? "[]")),
    price: String(row.price ?? ""),
    date: String(row.date),
    link: String(row.link ?? ""),
    imageUrl: String(row.image_url ?? ""),
    isMerch: row.is_merch === 1,
  }));
}

export async function saveFeedHealth(healthy: number, failed: number, total: number): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.execute({
    sql: `INSERT OR REPLACE INTO feed_health (id, healthy, failed, total, last_refresh) VALUES (1, ?, ?, ?, datetime('now'))`,
    args: [healthy, failed, total],
  });
}

export async function getFeedHealth(): Promise<{ healthy: number; failed: number; total: number; lastRefresh: string } | null> {
  const db = getClient();
  if (!db) return null;
  const result = await db.execute(`SELECT * FROM feed_health WHERE id = 1`);
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    healthy: Number(row.healthy),
    failed: Number(row.failed),
    total: Number(row.total),
    lastRefresh: String(row.last_refresh),
  };
}

export async function cleanOldFeedResults(): Promise<number> {
  const db = getClient();
  if (!db) return 0;
  const result = await db.execute(`DELETE FROM feed_results WHERE last_checked < datetime('now', '-30 days')`);
  return result.rowsAffected;
}

// Coffee rows are never deleted for age. This statement removes only a second
// copy of the same coffee (same roaster name, coffee name, link and release
// date), for example rows stored under an older id scheme. The roaster name
// is compared as LISTED_SQL compares it.
//
// Copies under two roaster names are kept. Renaming a listing gives its
// coffees new ids (buildStableId hashes the roaster name), so the old rows stay
// under the old name, and LISTED_SQL keeps them off the site. Deleting across
// names could delete the only copy of a listing that is on: with two listings
// that carry the same product, the last cleanup can keep the other listing's
// copy, and removing that listing would then hide the coffee.
export const DEDUPE_COFFEES_SQL = `
    DELETE FROM coffees
    WHERE rowid NOT IN (
      SELECT MAX(rowid)
      FROM coffees
      GROUP BY lower(trim(roaster)), coffee, link, date
    )
  `;

export async function cleanDuplicateCoffees(): Promise<number> {
  const db = getClient();
  if (!db) return 0;
  const result = await db.execute(DEDUPE_COFFEES_SQL);
  return result.rowsAffected;
}

export async function cleanOldData(): Promise<{ feedResults: number; duplicateCoffees: number }> {
  const [feedResults, duplicateCoffees] = await Promise.all([
    cleanOldFeedResults(),
    cleanDuplicateCoffees(),
  ]);
  return { feedResults, duplicateCoffees };
}

// One row per feed URL. fail_count counts consecutive failed runs and resets
// on success. A 304 reply carries no validators, so the stored ETag and
// Last-Modified are kept unless the reply sends new ones.
export const SAVE_FEED_RESULT_SQL = `
    INSERT INTO feed_results (url, status, last_checked, last_modified, etag, fail_reason, fail_count)
    VALUES (?, ?, datetime('now'), ?, ?, ?, CASE WHEN ? = 'error' THEN 1 ELSE 0 END)
    ON CONFLICT(url) DO UPDATE SET
      status = excluded.status,
      last_checked = excluded.last_checked,
      last_modified = COALESCE(excluded.last_modified, feed_results.last_modified),
      etag = COALESCE(excluded.etag, feed_results.etag),
      fail_reason = excluded.fail_reason,
      fail_count = CASE WHEN excluded.status = 'error' THEN feed_results.fail_count + 1 ELSE 0 END
  `;

export async function saveFeedResults(
  results: { url: string; status: string; failReason?: string; lastModified?: string; etag?: string }[],
): Promise<void> {
  const db = getClient();
  if (!db || results.length === 0) return;
  await chunkedBatchInsert(db, SAVE_FEED_RESULT_SQL, results, (r) => [
    r.url,
    r.status,
    r.lastModified ?? null,
    r.etag ?? null,
    r.failReason ?? null,
    r.status,
  ]);
}

export async function getFeedResults(): Promise<Record<string, string>> {
  const db = getClient();
  if (!db) return {};
  const result = await db.execute(`SELECT url, status FROM feed_results`);
  const map: Record<string, string> = {};
  for (const row of result.rows) {
    map[String(row.url)] = String(row.status);
  }
  return map;
}

// Feeds whose last run failed, with the reason and the consecutive-failure count.
export async function getFeedFailures(): Promise<Record<string, FeedFailure>> {
  const db = getClient();
  if (!db) return {};
  const result = await db.execute(
    `SELECT url, fail_reason, fail_count FROM feed_results WHERE status = 'error'`,
  );
  const map: Record<string, FeedFailure> = {};
  for (const row of result.rows) {
    map[String(row.url)] = { reason: String(row.fail_reason ?? "unknown"), count: Number(row.fail_count ?? 0) };
  }
  return map;
}

export interface FeedHttpMeta {
  lastModified?: string;
  etag?: string;
}

export async function getFeedHttpMeta(): Promise<Record<string, FeedHttpMeta>> {
  const db = getClient();
  if (!db) return {};
  const result = await db.execute(
    `SELECT url, last_modified, etag FROM feed_results WHERE last_modified IS NOT NULL OR etag IS NOT NULL`,
  );
  const map: Record<string, FeedHttpMeta> = {};
  for (const row of result.rows) {
    const meta: FeedHttpMeta = {};
    if (row.last_modified) meta.lastModified = String(row.last_modified);
    if (row.etag) meta.etag = String(row.etag);
    map[String(row.url)] = meta;
  }
  return map;
}

// --- Feed Suggestions ---

export interface FeedSuggestionRow {
  sourceUrl: string;
  suggestedFeedUrl: string | null;
  suggestedWebsite: string | null;
  preflightOk: boolean;
  reason: string | null;
  siteCheck: string | null;
  checkedAt: string;
}

export async function upsertFeedSuggestion(s: {
  sourceUrl: string;
  suggestedFeedUrl?: string | null;
  suggestedWebsite?: string | null;
  preflightOk: boolean;
  reason?: string | null;
  siteCheck?: string | null;
}): Promise<void> {
  const db = getClient();
  if (!db) return;
  // site_check is a migrated column, so the migration must have run.
  await ensureDbInit();
  await db.execute({
    sql: `INSERT OR REPLACE INTO feed_suggestions
          (source_url, suggested_feed_url, suggested_website, preflight_ok, reason, site_check, checked_at)
          VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
    args: [
      s.sourceUrl, s.suggestedFeedUrl ?? null, s.suggestedWebsite ?? null, s.preflightOk ? 1 : 0,
      s.reason ?? null, s.siteCheck ?? null,
    ],
  });
}

export async function listFeedSuggestions(): Promise<FeedSuggestionRow[]> {
  const db = getClient();
  if (!db) return [];
  // site_check is a migrated column, so the migration must have run.
  await ensureDbInit();
  const result = await db.execute(
    `SELECT source_url, suggested_feed_url, suggested_website, preflight_ok, reason, site_check, checked_at FROM feed_suggestions`,
  );
  return result.rows.map((row) => ({
    sourceUrl: String(row.source_url),
    suggestedFeedUrl: row.suggested_feed_url ? String(row.suggested_feed_url) : null,
    suggestedWebsite: row.suggested_website ? String(row.suggested_website) : null,
    preflightOk: Number(row.preflight_ok) === 1,
    reason: row.reason ? String(row.reason) : null,
    siteCheck: row.site_check ? String(row.site_check) : null,
    checkedAt: String(row.checked_at),
  }));
}

export async function deleteFeedSuggestion(sourceUrl: string): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.execute({ sql: `DELETE FROM feed_suggestions WHERE source_url = ?`, args: [sourceUrl] });
}

// --- Site Users ---

export async function dbGetSiteUsers(): Promise<SiteUser[]> {
  const db = getClient();
  if (!db) return [];
  const result = await db.execute(`SELECT username, password_hash, salt, created_at FROM site_users ORDER BY created_at ASC`);
  return result.rows.map((row) => ({
    username: String(row.username),
    passwordHash: String(row.password_hash),
    salt: String(row.salt),
    createdAt: String(row.created_at),
  }));
}

export async function dbGetSiteUserByUsername(username: string): Promise<SiteUser | null> {
  const db = getClient();
  if (!db) return null;
  const result = await db.execute({ sql: `SELECT username, password_hash, salt, created_at FROM site_users WHERE username = ?`, args: [username] });
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    username: String(row.username),
    passwordHash: String(row.password_hash),
    salt: String(row.salt),
    createdAt: String(row.created_at),
  };
}

export async function dbAddSiteUser(user: SiteUser): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.execute({
    sql: `INSERT OR REPLACE INTO site_users (username, password_hash, salt, created_at) VALUES (?, ?, ?, ?)`,
    args: [user.username, user.passwordHash, user.salt, user.createdAt || new Date().toISOString()],
  });
}

export async function dbRemoveSiteUser(username: string): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.execute({ sql: `DELETE FROM site_users WHERE username = ?`, args: [username] });
}

// --- Site Settings (key/value) ---

export async function dbGetSettings(keys: string[]): Promise<Record<string, string>> {
  const db = getClient();
  if (!db || keys.length === 0) return {};
  const placeholders = keys.map(() => "?").join(", ");
  const result = await db.execute({
    sql: `SELECT key, value FROM site_settings WHERE key IN (${placeholders})`,
    args: keys,
  });
  const map: Record<string, string> = {};
  for (const row of result.rows) {
    map[String(row.key)] = String(row.value);
  }
  return map;
}

export async function dbSetSetting(key: string, value: string): Promise<void> {
  const db = getClient();
  if (!db) return;
  await db.execute({
    sql: `INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)`,
    args: [key, value],
  });
}

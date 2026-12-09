## Development Log

## 2026-04-01 — Planning pass for admin hardening and feed-master workflow

### User request summary
- Move feed editing/admin controls off the public feed page path.
- Protect admin for owners only.
- Make admin control the canonical (MASTER) source list used by public site.
- Add source by entering store URL and attempting auto-feed discovery.
- Allow feed list export as CSV.
- Ensure only prior 30 days of feeds/data are retained.
- Provide a plan and get approval before implementation.

### Repository reconnaissance performed
- Identified current admin page at `/admin` (`src/app/admin/page.tsx`) with add/toggle/remove controls.
- Found public page links directly to admin via a header icon (`src/components/CoffeeTable.tsx`).
- Found `/api/sources` endpoint currently unauthenticated and in-memory backed via `src/lib/sources.ts` loaded from `data/sources.json`.
- Confirmed DB retention logic exists for `coffees` table via `cleanOldEntries()` and `getCoffees()` date filter in `src/lib/db.ts`, but sources are not persisted in DB.
- Confirmed cron and refresh paths call pruning (`src/app/api/cron/route.ts`, `src/app/api/coffees/route.ts`).

### Planned implementation approach (pending user approval)
1. Add owner-only protection middleware for an admin namespace route.
2. Move admin UI under a non-public path and remove direct public-page link.
3. Migrate source-of-truth feed sources from in-memory JSON to DB-backed master table with CRUD APIs.
4. Add feed auto-discovery service that takes store URL and attempts to locate/validate RSS/Atom feed URL(s).
5. Add CSV export endpoint for current master feed list.
6. Keep/verify 30-day retention with explicit scheduled pruning and coverage for related feed health data.
7. Validate flows manually and with lightweight checks.

### Status
- Waiting for explicit user approval before coding the feature work.

## 2026-04-01 — Implementation after approval

### Implemented
- Moved owner feed admin UI from `/admin` to `/owner/feeds`.
- Added middleware-based Basic Auth protection for `/owner/*` and `/api/admin/*` using `OWNER_USERNAME` / `OWNER_PASSWORD`.
- Added DB-backed `feed_sources` master table with seed import from `data/sources.json` on first run.
- Refactored source reads/writes through `src/lib/sourceStore.ts` to use DB in Turso and memory fallback locally.
- Updated feed fetch pipeline to use enabled master sources from the new store abstraction.
- Added owner API endpoints:
  - `GET/POST /api/admin/sources`
  - `GET /api/admin/sources/csv`
- Added feed discovery helper (`src/lib/feedDiscovery.ts`) to discover feed URL from roaster store URL using HTML autodiscovery + common feed paths.
- Updated owner admin UI to support:
  - Quick add by store URL (auto-discovery)
  - Manual add by feed URL
  - CSV download
- Made legacy `/api/sources` read-only (no public mutating actions).
- Extended retention cleanup to delete old `feed_results` rows (>30 days) along with old coffee rows.

### Build result
- `npm run build` passed.
- Existing warning remains in repository config: unrecognized `serverExternalPackages` key in `next.config.mjs` (pre-existing).

## 2026-04-01 through 2026-04-05 — Password protection attempts (PRs #9–#20)

### Summary
12 PRs attempted to fix "password not working" after site protection was added in PR #9.
Each addressed a real secondary issue but none fixed the actual root cause.

### Issues fixed along the way
- PR #9: Initial site password protection with admin-managed users
- PR #10: Edge Runtime incompatibility with password hashing
- PR #11: Edge/Node runtime mismatch causing bypass
- PR #12: Required persistent auth storage
- PR #13: Removed stale caches, added cache-busting to middleware check
- PR #14: Replaced self-fetch with direct Turso query
- PR #15: Protection check fallback for Edge middleware
- PR #16: Site protection fallback state sync across runtimes
- PR #17: Allowed site auth admin actions with in-memory store
- PR #18: Fixed local site protection persistence and fallback checks
- PR #19: Refactored CoffeeTable into testable modules, added Vitest test suite (109 tests)
- PR #20: Replaced dynamic DB check with env var for protection status

### Why none of these fixed the problem
Two root causes were missed by every attempt:

1. **Login could never succeed.** The login form validated against a `site_users` store
   (DB or `data/local-auth.json`) which was always empty. `OWNER_USERNAME`/`OWNER_PASSWORD`
   were only used for Basic Auth on admin routes — the login form never checked them.
   Chicken-and-egg: you need to be logged in to create users, but you can't log in without users.

2. **Middleware protection never activated.** The middleware checked
   `process.env.SITE_PROTECTION_ENABLED === "true"` but this env var was never added to
   Vercel. Only `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and `DATABASE_URL` were configured.
   The gate evaluated to `false` and every request passed through. All 12 PRs changed code
   behind this gate that never executed.

## 2026-04-06 — Password protection: root cause identified and fixed

### Root cause 1: Login form had no valid credentials
The auth system had two separate credential stores:
1. `OWNER_USERNAME` / `OWNER_PASSWORD` env vars — used ONLY for HTTP Basic Auth
   on `/owner/*` and `/api/admin/*` routes (middleware.ts)
2. `site_users` store (DB table or `data/local-auth.json`) — used by the login
   form at `/login` via `POST /api/auth/login` → `validateSiteUser()`

When protection was enabled, middleware redirected to `/login`. The user entered their
owner password. But `validateSiteUser()` only checked the `site_users` store, which was
empty. Login always failed with "Invalid credentials."

**Fix:** `src/lib/siteAuthStore.ts` → `validateSiteUser()` now falls back to checking
`OWNER_USERNAME`/`OWNER_PASSWORD` env vars when no matching site user is found. The
owner can always log in.

### Root cause 2: SITE_PROTECTION_ENABLED was never set in Vercel
Confirmed via screenshot of Vercel Environment Variables dashboard — only database vars
were configured. The middleware gate:
```
process.env.SITE_PROTECTION_ENABLED === "true" → undefined === "true" → false
```
...caused every request to pass through unprotected.

**Fix:** Changed protection logic to auto-enable when `OWNER_PASSWORD` is set:
- `middleware.ts`: `!!process.env.OWNER_PASSWORD && process.env.SITE_PROTECTION_ENABLED !== "false"`
- `src/lib/authGuard.ts`: same logic in `isProtectionEnabled()`
- `src/app/api/admin/site-auth/route.ts`: same logic for admin panel status badge
- No separate `SITE_PROTECTION_ENABLED` toggle needed. Set `OWNER_PASSWORD` → site is protected.
- To explicitly disable: set `SITE_PROTECTION_ENABLED=false`.

### Defense-in-depth hardening also applied
- `middleware.ts`: Wrapped in try/catch — exceptions redirect to `/login` or return 401 (fail-closed)
- `src/lib/authGuard.ts`: New shared auth utility for server components and API routes (fail-closed)
- `src/app/page.tsx`: Server-side auth check + `export const dynamic = "force-dynamic"` (prevents static generation)
- `src/app/api/coffees/route.ts`: Route-level auth guard
- `src/app/api/sources/route.ts`: Route-level auth guard
- `src/lib/session.ts`: `getSecret()` throws in production if no `SESSION_SECRET` or `OWNER_PASSWORD`
- `src/hooks/useCoffeeData.ts`: Client detects 401 → redirects to `/login`
- `src/lib/__tests__/authGuard.test.ts`: Tests for all auth scenarios including fail-closed on crypto errors
- `.env.example`: Documents all required env vars

### Admin panel updated
- Status badge and API endpoint now use the new auto-enable logic
- UI text changed from "Controlled by `SITE_PROTECTION_ENABLED` env var" to
  "Automatically enabled when `OWNER_PASSWORD` is set"

### User action required
Add to Vercel Environment Variables (All Environments):
- `OWNER_USERNAME` — login username (you choose this)
- `OWNER_PASSWORD` — login password (you choose this; also enables site protection)
- `SESSION_SECRET` — random 32+ character string for session signing

Then redeploy.

### Commits on branch `claude/fix-password-middleware-6k7Fx`
1. `e5d7149` — Harden auth to fail-closed with defense-in-depth
2. `045897e` — Fix login: fall back to owner credentials when no site users exist
3. `a797aa8` — Auto-enable site protection when OWNER_PASSWORD is set
4. `8ccca33` — Update admin panel to reflect auto-enable protection logic

### Key lessons for future sessions
- **ALWAYS read the DEVLOG before starting.** This would have prevented 12 redundant fix attempts.
- **ALWAYS trace the actual user action end-to-end before fixing infrastructure.** Nobody followed the login POST to see that `validateSiteUser()` was checking an empty store.
- **ALWAYS check env vars in the deployment environment.** The middleware code was correct — the env var it depended on was never set.
- **Update the DEVLOG with findings.** Each session that fails to record its diagnosis forces the next session to start from scratch.

---

## 2026-04-07 — Broad refactor + test plan

### Scope
A cleanup pass after the 2026-04 auth hardening. Goals:
- Cut down a 319-line `CoffeeTable.tsx` and a 302-line `feedParser.ts`.
- Remove `any` types from `siteAuth.ts`.
- Stop swallowing errors silently in feed parsing/discovery.
- Dedupe chunked batch inserts in `db.ts`.
- Stop calling `initDb()` on every read in `sourceStore.ts`.
- Drop the `globalThis`-style cache in `/api/coffees`.
- Add new unit tests and a written test plan.

### Phases
- **A — leaf utilities.** Added `lib/logger.ts` (silent under Vitest).
  Extracted constants from `heuristics.ts` into `lib/heuristicsData.ts`.
  Split `extractNotes` into `tokenizeNotesSegment`,
  `filterNoiseTokens`, `normalizeNoteCase`, plus three small `collect*`
  helpers; the public `extractNotes` is now a short orchestrator.
  Added `lib/feedParserHelpers.ts` with `decodeHtml`, `deepString`,
  `deepText`, `extractImage*`, `extractShopifyTags`,
  `extractProductType`, `extractShopifyPrice`. `feedParser.ts` now just
  selects entries and maps them through the helpers, and routes
  parse failures through `logger.warn` instead of `catch {}`.
- **B — db / storage.** Added a generic `chunkedBatchInsert<T>` helper
  in `db.ts` and used it from both `upsertCoffees` and
  `saveFeedResults`. Memoized `initDb()` in `sourceStore.ts` via a
  module-scoped `initPromise` (with `__resetSourceStoreInitForTests`
  for tests). Replaced all four `any` casts in `siteAuth.ts` with a
  proper `AuthData` interface and an `isAuthData` type guard.
- **C — api / observability.** Renamed the `globalCache` in
  `/api/coffees` to a clearly module-scoped `localCache` with a
  documented TTL constant. Wired `feedDiscovery.ts` to log
  fetch failures and invalid feed XML through `logger.warn`.
- **D — component split.** Created `src/components/coffee-table/`
  with `useCoffeeFilters.ts`, `CoffeeTableFilters.tsx`,
  `CoffeeTableHeader.tsx`, `CoffeeTableRow.tsx`. `CoffeeTable.tsx`
  shrunk from 319 lines to a thin orchestrator that wires the data
  hook to those sub-components. The default export and the
  `@/components/CoffeeTable` import path are unchanged, so no callers
  needed updates.

### Behavior delta
None intended. The only user-visible change is the rename of the
local-dev cache variable in `/api/coffees`; semantics are identical.

### New tests
+45 tests across five files, all green alongside the existing 109:

- `src/lib/__tests__/feedParserHelpers.test.ts` — image / price /
  text helpers, with fixtures for s:image, media:content,
  media:thumbnail, itunes:image, and HTML scrape fallback.
- `src/lib/__tests__/heuristicsHelpers.test.ts` — tokenize, filter,
  normalize.
- `src/lib/__tests__/db.test.ts` — `chunkedBatchInsert`: empty,
  exact-multiple, ragged, and error-propagation cases against a fake
  client.
- `src/lib/__tests__/sourceStore.test.ts` — verifies `initDb` is called
  exactly once across parallel reads, and again after the test reset
  helper.
- `src/lib/__tests__/siteAuth.test.ts` — `isAuthData` type guard.

`npm test` reports 14 files / 154 tests passing. `npx tsc --noEmit`
is clean.

### Docs
- `README.md` — repository map updated to list the new
  `coffee-table/` directory and the new `lib/` files; testing section
  links to `TEST_PLAN.md`.
- `TEST_PLAN.md` (new) — coverage matrix, refactor-specific
  assertions, manual e2e smoke checklist, known gaps.

### Follow-ups
- Component tests for `CoffeeTable*` (needs `jsdom` +
  `@testing-library/react`).
- API route test for `/api/coffees` (mock `getCoffees`,
  `fetchAllFeeds`, assert local cache TTL).
- Playwright e2e covering the first 5 smoke steps in `TEST_PLAN.md`.
- Add coverage gating to CI once the above land.

---

## 2026-04-08 — Two-step triage for failed feeds

### Scope
Replace the old "Rescan failed feeds" behavior (which just re-ran the
autodiscovery path from `feedDiscovery.ts` and produced a binary
"candidate found" / "no candidate" outcome) with a richer two-step
triage pipeline that classifies each failing source into one of three
actionable states: `recommend_add`, `recommend_deletion`, or
`manual_review`. Admin panel UI extended to render all three.

### Spec implemented
Per failing source:

1. **Step 1 — site alive check.** GET the roaster's root URL with
   `redirect: "follow"` and the existing `FEED_TIMEOUT_MS` (5s). A site
   is dead on:
   - `fetch` throwing (DNS failure, network error, timeout/abort).
   - Status `404`, `410`, `451`.
   - Persistent `5xx` (cron has already retried).
   - Redirect to an unrelated registrable domain (cheap `www.`-strip +
     lowercased host compare — PSL-correct solution deferred).
   Status `401`/`403` is treated as "alive but gated" and falls through
   to manual review.

2. **Step 2 — feed reconstruction** (alive only). Build up to 12
   candidate product-listing pages from:
   - Spec-ordered static paths: `/collections/all`, `/collections/coffee`,
     `/collections/coffees`, `/shop`, `/products`, `/store`.
   - Anchors crawled from the root HTML whose visible text / aria-label /
     title contains any of: `all coffees`, `coffees`, `shop`, `products`,
     `collections`. Off-domain anchors filtered out, fragments stripped,
     candidates deduped while preserving order.

   For each candidate product page, probe feed URLs in order by
   appending `.atom`, `.rss`, `/feed`, `/rss`, `/atom`. Each probe does
   HEAD first (fast reject on wrong content-type), then GET. A feed is
   accepted only when:
   - HTTP 200 on GET.
   - `Content-Type` header contains `xml`, `rss`, or `atom`
     (case-insensitive substring — handles `application/atom+xml;
     charset=utf-8`).
   - Body parses with `fast-xml-parser` AND has ≥1 `feed.entry` (Atom),
     `rss.channel.item` (RSS), or `rdf:RDF.item` (RDF). Handles
     single-vs-array children.
   Short-circuits on first valid feed.

3. **Classification:**
   - `siteAlive = false` → `recommend_deletion`.
   - Alive + feed found → `recommend_add` with `discoveredFeedUrl` and
     `discoveredWebsite`.
   - Alive + no feed after all probes → `manual_review`.

Deliberately does **not** call `validateFeedUrl` from `feedValidator.ts`
— that helper additionally requires a non-merch coffee entry via
`heuristics.ts`, which is stricter than the spec (which only requires
≥1 entry/item). Using the stricter check would under-count feeds for
roasters that just launched.

### Files
- `src/lib/feedTriage.ts` (new, ~370 lines) — pure module, no DB. Public
  API: `triageFailedFeed(source)`, `triageFailedFeeds(sources, concurrency=5)`,
  `TriageStatus`, `TriageResult`.
- `src/lib/__tests__/feedTriage.test.ts` (new, ~270 lines) — 12 cases
  covering all three outcomes, offsite redirect, www-redirect treated as
  alive, 5xx, wrong content-type rejection, empty-feed rejection, anchor
  crawl with off-domain filter, short-circuit on first hit, and a batch
  ordering test. All green.
- `src/app/api/admin/sources/route.ts` — `rescan_failed` now calls
  `triageFailedFeeds` instead of `suggestReplacementsForFailed`. New
  `delete_dead_source` action for the dead-site button (removes source
  and deletes the suggestion atomically). Existing
  `approve_suggestion` / `dismiss_suggestion` actions unchanged and
  still work for `recommend_add` / `manual_review`.
- `src/app/owner/feeds/page.tsx` — the suggestion-card block now
  branches on `suggestion.reason`:
  - `recommend_add` → green "Recommend add: discovered working feed"
    card with the existing Approve & replace button.
  - `site_dead` → red "Recommend deletion: site appears dead" card
    with a new Delete source button (behind `window.confirm`).
  - `manual_review` → gray "Manual review needed" card with Dismiss.
  - Fallback → legacy amber card preserved for any pre-existing
    `feed_suggestions` rows from the old pipeline.
  The "Rescan failed feeds" button's status message now reads
  `"Triaged N failed feeds: X recommend add, Y recommend deletion,
  Z manual review."`
- `scripts/triage-failed-feeds.ts` (new) — read-only verification
  script. Run via `TURSO_DATABASE_URL=... npx tsx
  scripts/triage-failed-feeds.ts [limit]` to triage up to `limit`
  real failing sources from the DB and print a JSON table + summary
  counts. Not run in this session (no Turso credentials in sandbox).

### DB schema
**Unchanged.** The existing `feed_suggestions` table is reused by
mapping triage outcomes onto existing columns:

| Triage status         | `suggested_feed_url` | `suggested_website` | `preflight_ok` | `reason`          |
|-----------------------|----------------------|---------------------|----------------|-------------------|
| `recommend_add`       | discovered URL       | discovered website  | `1`            | `recommend_add`   |
| `recommend_deletion`  | `null`               | `null`              | `0`            | `site_dead`       |
| `manual_review`       | `null`               | `null`              | `0`            | `manual_review`   |

No migration required.

### Files NOT touched (per constraints)
- `src/lib/feedDiscovery.ts` — existing autodiscovery, frozen.
- `src/lib/feedSuggestion.ts` — kept importable; no longer wired into
  `rescan_failed` but tests still pass.
- `src/lib/feedFetcher.ts`, `src/app/api/cron/route.ts` — failure-marking
  pipeline, frozen.
- `src/lib/db.ts` schema — no new columns.

### Test status
- Full Vitest suite: **174/176 passing**. The 2 failures
  (`heuristics.test.ts`, `feedParser.test.ts`) are pre-existing on
  `main` and unrelated to this feature (verified via `git stash` +
  rerun). They concern flavor-note extraction ("Chocolate" vs
  "Dark Chocolate") and are not touched by this change.
- `tsc --noEmit` clean.
- `next build` succeeds with no new warnings.

### Known risks flagged during planning
1. **5xx handling is aggressive.** Persistent 5xx at triage time is
   classified as `recommend_deletion`. An alternative (downgrade to
   `manual_review:transient_error`) would be more conservative but
   produces more admin noise. Current default: the cron has already
   retried, so a persistent 5xx is usually real.
2. **Off-domain redirect detection is heuristic.** Any cross-
   registrable-domain redirect (after `www.`-strip) is flagged as
   `recommend_deletion`. False positives are possible when a roaster
   legitimately moves to `shop.myshopify.com` or similar. A PSL-based
   comparison + a parking-sentinel allowlist (`parking`, `sedoparking`,
   `hugedomains`, `godaddy`) would reduce this; deferred. Admins can
   dismiss false positives with one click.
3. **HTTP request fan-out.** Worst case per source is ~1 (root) + 12
   (product pages) × 5 (suffixes) × up to 2 (HEAD then GET) ≈ 90 fetches.
   With concurrency 5 that's bursty but short-circuits on first hit. Not
   intended for per-cron-tick invocation; admin-triggered only.
4. **No 200KB body cap** before XML parsing. A malicious HTML-as-XML
   response could slow the parser; mitigated in practice by the 5s
   fetch timeout and the content-type gate.
5. **`feed_suggestions.reason` encoding drift.** The old pipeline wrote
   values like `"http_error"`, `"ok"`, `"no_candidate_found"`. The new
   pipeline writes `"recommend_add"`, `"site_dead"`, `"manual_review"`.
   The UI's fallback branch still renders any unrecognized `reason`
   value, so mixed rows are handled gracefully during rollout.

### Commit
- `6c86e6c` — Add two-step triage for failed feeds. Branch:
  `claude/retry-failed-feeds-zf5vP`.

### Follow-ups
- Verify against 3–5 real failing feeds via
  `scripts/triage-failed-feeds.ts` (requires Turso credentials).
- Consider downgrading persistent 5xx to `manual_review` if admin
  deletion recommendations turn out to be noisy in practice.
- Consider adding a parking-sentinel allowlist or a PSL-based
  registrable-domain comparison (`tldts` dep) to reduce off-domain
  redirect false positives.
- Optional: cap XML parser input at 200KB as defense-in-depth.

---

## 2026-04-09 — Fix coffees excluded from /api/coffees response

### Bug
Valid coffees present in the Turso `coffees` table were excluded from
the `/api/coffees` API response (696 shown vs. more in DB). Example:
Dayglow "Pastel Hour" ($33, Washed) existed in the database but was
not displayed on the site.

### Root cause
The `date` column in the `coffees` table stores the RSS/Atom
**publication date** — the date the product was first added to the
store, which can be months old for long-running listings. Three layers
of 30-day filtering used this column:

1. `getCoffees()` in `src/lib/db.ts`: SQL `WHERE date >= datetime('now',
   '-30 days')` — lexicographic string comparison against publication
   dates, which fails for non-ISO formats and excludes valid old listings.
2. `cleanOldEntries()` in `src/lib/db.ts`: `DELETE FROM coffees WHERE
   date < datetime('now', '-30 days')` — same issue.
3. `fetchAllFeeds()` in `src/lib/feedFetcher.ts`: application-level
   filter that rejected entries with parseable dates >30 days old but
   inconsistently passed entries with unparseable dates (`!d`/NaN
   check).

After PRs #29–#30 introduced feed source triage (enable/disable
sources), disabled sources stopped being re-fetched. Their coffees
were never re-upserted, so `created_at` was never refreshed, and the
coffees aged out of the 30-day window.

**No JOINs** against `feed_health`, `feed_sources`, or
`feed_suggestions` existed — the initial hypothesis was incorrect.

### Fix
Switched the retention/visibility filter from `date` (publication
date) to `created_at` (ingestion/last-seen timestamp). The
`created_at` column already existed on the `coffees` table with
`DEFAULT (datetime('now'))` and is reset on every `INSERT OR REPLACE`,
making it an effective "last seen in feed" timestamp.

1. **`src/lib/db.ts` — `getCoffees()`**: changed filter and sort from
   `date` to `created_at`.
2. **`src/lib/db.ts` — `cleanOldEntries()`**: changed deletion filter
   from `date` to `created_at`.
3. **`src/lib/db.ts` — `initDb()`**: added
   `idx_coffees_created_at` index.
4. **`src/lib/feedFetcher.ts`**: removed the 30-day application-level
   date filter entirely. Feeds naturally limit their output; the DB
   layer handles retention via `created_at`.
5. **`src/lib/constants.ts`**: removed unused `THIRTY_DAYS_MS`.
6. **`src/lib/__tests__/feedFetcher.test.ts`**: updated test — entries
   with old publication dates are now included.

### What did NOT change
- The `date` field still stores the publication date (used for display
  and stable ID generation via `buildStableId()`).
- The `CoffeeEntry` type is unchanged.
- Front-end sorting by date still uses the publication date.
- No schema migration needed.

---

## 2026-04-09 — Fix stale RSS content from Next.js Data Cache

### Bug
The cron job reported 816 items "inserted" but no Apr 9 coffees
appeared — all entries were dated Apr 8 or older. The feed fetcher
was re-upserting stale cached XML on every run, not fresh feed
content.

### Root cause
Next.js 14 extends the global `fetch()` with aggressive caching by
default (the "Data Cache"). Every `fetch()` call in a server context
is cached indefinitely unless opted out. The `fetch()` calls in the
feed pipeline lacked a `cache` directive, so Next.js served cached
responses for every RSS/Atom feed URL. The 816 "insertions" were
`INSERT OR REPLACE` re-upserts of identical stale XML, producing no
new coffees.

### Fix
Added `cache: "no-store"` to every `fetch()` call that retrieves
external RSS/Atom feed or web content:

1. **`src/lib/feedFetcher.ts`** — `fetchOne()`: the primary feed
   fetch path used by cron and manual refresh.
2. **`src/lib/feedTriage.ts`** — `safeFetch()`: used by the two-step
   triage pipeline (site alive check + feed probing).
3. **`src/lib/feedValidator.ts`** — `fetchWithTimeout()`: used by
   feed validation during suggestion approval.
4. **`src/lib/feedDiscovery.ts`** — `fetchText()`: used by feed
   auto-discovery when adding a source by store URL.

---

## 2026-04-09 — Fix INSERT OR REPLACE resetting created_at on cron upsert

### Bug
Coffee count inflated to 3,142. The 30-day cleanup
(`cleanOldEntries`) never removed rows, and `getCoffees()` returned
every coffee ever scraped instead of only those first seen within the
last 30 days.

### Root cause
`upsertCoffees()` used `INSERT OR REPLACE`, which internally deletes
the existing row and inserts a new one. Because `created_at` has
`DEFAULT (datetime('now'))` and was not in the upsert column list, it
was reset to "now" on every cron run. This turned `created_at` into a
"last seen" timestamp rather than "first seen," so nothing ever aged
past the 30-day window.

### Fix
Changed the SQL in `upsertCoffees()` from `INSERT OR REPLACE` to
`INSERT ... ON CONFLICT(id) DO UPDATE SET ...` with an explicit
`created_at = coffees.created_at` clause:

1. **`src/lib/db.ts` — `upsertCoffees()`**: replaced
   `INSERT OR REPLACE` with `INSERT ... ON CONFLICT(id) DO UPDATE SET`
   listing all mutable columns and preserving `created_at` via
   `created_at = coffees.created_at`.

For new rows, `DEFAULT (datetime('now'))` still applies, giving a true
"first seen" date. No schema migration needed.

### What did NOT change
- The `chunkedBatchInsert` helper is unchanged — it accepts any SQL
  string.
- The `toArgs` callback produces the same 11 values in the same order.
- No schema migration needed — `id TEXT PRIMARY KEY` is already the
  conflict target.
- Display and cleanup queries (already using `created_at`) work
  correctly now that existing rows keep their original timestamp.

---

## 2026-04-09 — Refine upsert clause and remove misplaced cleanOldData call

### Changes

1. **`src/lib/db.ts` — `upsertCoffees()`**: removed the explicit
   `created_at = coffees.created_at` line from the `ON CONFLICT ... DO
   UPDATE SET` clause. In SQLite, omitting a column from the UPDATE SET
   leaves the existing value untouched — the effect is identical but the
   SQL is cleaner.

2. **`src/app/api/coffees/route.ts`**: removed the `await cleanOldData()`
   call from the `forceRefresh` branch and removed `cleanOldData` from
   the import. Destructive cleanup must not execute on read/refresh
   endpoints. The call already exists in `src/app/api/cron/route.ts`
   (line 22), which is the sole correct location.

### What did NOT change
- `src/app/api/cron/route.ts` is untouched — it already calls
  `cleanOldData()` and remains the only place for cleanup.
- No schema or behavior change — both edits preserve identical runtime
  semantics while improving code hygiene.

---

## 2026-04-10 — Investigation and fix: coffee count inflated to 3,147

### Problem
After PRs #31–#35 (four successive fixes), the coffee count inflated from
~692 to ~3,147 and was unstable across page refreshes. Each PR fixed a
real issue but the compound effect made things worse.

### Investigation findings

**Database state (inferred from code):** All `created_at` values in the
`coffees` table were reset to ~2026-04-09 by the old `INSERT OR REPLACE`
(which deletes-then-inserts, resetting `DEFAULT (datetime('now'))`).
PR #33 fixed the upsert to `ON CONFLICT DO UPDATE SET` (preserving
`created_at`), but the damage was already done — every row now has a
recent `created_at`, so:
- `getCoffees()` returns all ~3,147 rows (nothing excluded by 30-day
  `created_at` filter)
- `cleanOldEntries()` deletes nothing (all `created_at` within 30 days)

**Instability root cause:** Two code paths returned different data:
1. **Normal page load** (`GET /api/coffees`): called `getCoffees()` →
   DB-filtered result (~3,147 rows with corrupted `created_at`)
2. **Force refresh** (`GET /api/coffees?refresh=true`): called
   `fetchAllFeeds()` then returned the **raw fetch result** directly —
   NOT the DB-filtered `getCoffees()`. The raw result varies per
   request depending on which feeds succeed/timeout, causing a
   different count on every refresh.

**Re-accumulation risk:** Even after a one-time DELETE of old rows,
the cron would re-fetch old-publication-date entries from feeds and
re-insert them with `created_at = now()`. Without a `date`-based
filter, old listings would accumulate again within one cron cycle.

### Fix (three parts)

**Part A — Stable refresh response** (`src/app/api/coffees/route.ts`):
Changed the `forceRefresh` branch to call `getCoffees()` after
upserting instead of returning the raw feed result. Both code paths
now return identically filtered DB data → stable count.

**Part B — Date-based cleanup and filtering** (`src/lib/db.ts`):
1. `cleanOldEntries()`: changed from
   `WHERE created_at < datetime('now', '-30 days')` to
   `WHERE created_at < ... OR date < datetime('now', '-30 days')`.
   On the next cron run this deletes all rows with old publication
   dates (the one-time cleanup) AND prevents re-accumulation going
   forward.
2. `getCoffees()`: added `AND date >= datetime('now', '-30 days')` to
   the WHERE clause so old-publication-date entries are never shown,
   even between cron runs.

**Part C — Verification:** After deployment, trigger the cron from the
Vercel dashboard. `cleanOldEntries()` will delete rows with
`date < 30 days`, bringing the count to ~700. Subsequent cron runs
will re-fetch old-date entries from feeds (upserted into DB) but
`cleanOldEntries()` immediately removes them, and `getCoffees()`
never returns them.

### Files changed
- `src/app/api/coffees/route.ts` — forceRefresh reads back via
  `getCoffees()` after upsert
- `src/lib/db.ts` — `getCoffees()` adds `date` filter;
  `cleanOldEntries()` adds `date`-based DELETE

### What did NOT change
- `src/app/api/cron/route.ts` — unchanged, still the sole location
  for `cleanOldData()`
- `upsertCoffees()` — unchanged, `ON CONFLICT DO UPDATE SET` still
  correctly preserves `created_at`
- Schema — no migration needed

### Key lessons
- **Read the actual code, not just descriptions of what previous fixes
  did.** The DEVLOG described the upsert fix correctly but didn't
  mention the forceRefresh path returning raw data.
- **Trace both code paths for any endpoint.** The normal and refresh
  paths in `/api/coffees` returned different datasets — a classic
  source of instability.
- **One-time cleanups don't work when a recurring process re-creates
  the data.** The cron re-fetches old-date entries on every run, so
  cleanup must be permanent, not one-shot.
- **Destructive operations (DELETE) must only run in the cron handler,
  never on read requests.** This was already fixed in PR #34 and
  remains correct.

### 2026-04-13
- Added conditional HTTP fetching with `If-Modified-Since` and `ETag` support to skip re-downloading unchanged feeds
- Modified `src/lib/feedFetcher.ts` (fetchOne accepts metadata, fetchAllFeeds loads/saves it), `src/lib/db.ts` (schema migration adds `last_modified`/`etag` columns to `feed_results`, new `getFeedHttpMeta` query, extended `saveFeedResults`)
- Non-Turso path uses module-scoped Map; Turso path persists to `feed_results` table
- 304 responses count as healthy with zero entries; no caller changes needed

### 2026-04-12
- Initialized project governance files (CLAUDE.md, MANIFEST.md, DEVLOG.md)
- No code changes
- Created AUDIT.md from codebase audit — 5 violations documented.

### 2026-04-13
- Refactored `src/app/owner/feeds/page.tsx` from 547-line monolith into 15 focused modules (5 hooks, 9 components, 1 pure-function lib)
- New files in `src/components/owner-feeds/`, `src/lib/feedFilters.ts`, types added to `src/lib/types.ts`
- Page.tsx is now a 46-line orchestrator; all functions ≤50 lines
- Gotcha: `useOwnerActions` had to be split into `useOwnerActions` + `useOwnerCron` — shared `setStatusMessage` threaded via params to stay under 50-line limit

### 2026-04-13
- Fixed swallowed errors in coffee API route and useCoffeeData hook (AUDIT.md #2)
- `src/app/api/coffees/route.ts`: both catch blocks now log via `logger.error` before returning fallback data
- `src/hooks/useCoffeeData.ts`: empty catch block now logs via `logger.warn`
- No behavior change — fallback/keep-data strategy preserved, errors are now observable

### 2026-04-13
- Eliminated shared mutable state in `src/lib/sources.ts` (AUDIT.md #3)
- `sources.ts`: converted 7 exported functions over 2 module-level variables into a `createInMemoryStore()` factory; all state lives in closure
- `sourceStore.ts`: owns the singleton store privately; added `getSourceHealth()`/`setSourceHealth()` to centralize health data access
- Route files (`coffees/route.ts`, `admin/sources/route.ts`, `sources/route.ts`) no longer import from `sources.ts` — all access goes through `sourceStore`
- No behavior change — same lazy-load, same cross-request persistence in dev

### 2026-04-13
- Added input validation to admin API routes (AUDIT.md #4)
- `src/app/api/admin/sources/route.ts`: all 7 action handlers now validate types and shapes; URL inputs validated via `new URL()`; `remove` and `toggle` actions no longer pass unvalidated input to downstream functions
- `src/app/api/auth/login/route.ts`: username/password checked as strings, not just truthy
- `src/app/api/admin/site-auth/route.ts`: username/password/action checked as strings
- No behavior change for valid inputs; invalid inputs now return 400 with descriptive messages

### 2026-04-13
- Refactored `checkSiteAlive` and `triageFailedFeed` in `src/lib/feedTriage.ts` to comply with 50-line function limit (AUDIT.md #5)
- Extracted `classifyAfterRedirect` (post-redirect response classification) and `probeForWorkingFeed` (product page crawl + feed probing) as module-private helpers
- No export, interface, or test changes; all 12 existing tests pass unchanged
- Gotcha: status-check ordering is deliberate — hard-dead/5xx before redirect check, auth-gated after — split boundary preserves this

### 2026-04-13
- Audit compliance review: confirmed all 5 AUDIT.md fixes resolved; ran fresh full-codebase scan
- Created AUDIT-2.md with 5 new top violations (3 pre-existing function-length in route handlers and db.ts, 1 pre-existing in feedTriage, 1 introduced during Fix #5)
- Two minor issues introduced during Fix #1: fire-and-forget in useOwnerCron.ts:45, borderline 53-line SiteAccessControl component
- Updated MANIFEST.md with 15 new files from Fix #1 refactoring and updated module descriptions
- Gotcha: `probeForWorkingFeed` extracted from `triageFailedFeed` in Fix #5 is itself 55 lines — extraction moved the violation rather than eliminating it

### 2026-04-13
- Refactored POST handler in `src/app/api/admin/sources/route.ts` from 133-line monolith into 8 module-private handler functions + thin dispatcher (AUDIT-2.md #1)
- All functions ≤26 lines; POST dispatcher is 21 lines
- No export, interface, or response shape changes; pure mechanical extraction
- No new files created — all handlers remain in the same route file

### 2026-04-13
- Refactored `initDb` in `src/lib/db.ts` from 83-line monolith into 3 parts (AUDIT-2.md #2)
- Extracted `SCHEMA_DDL` module-level const (DDL strings), `createSchema(db)` (3 lines), `seedFeedSources(db)` (18 lines)
- `initDb()` is now a 5-line orchestrator; no export, signature, or caller changes
- No new files; all helpers are module-private

### 2026-04-13
- Refactored GET handler in `src/app/api/coffees/route.ts` from 73-line monolith into thin dispatcher + `handleWithDb` helper (AUDIT-2.md #3)
- GET is now 14 lines; `handleWithDb` is 43 lines — both under the 50-line limit
- Merged duplicate normal-read return branches (empty vs non-empty DB) into one using `isEmpty` flag
- No export, interface, or response shape changes; `handleWithDb` mirrors existing `handleWithoutDb` pattern

### 2026-04-13
- Refactored `crawlKeywordAnchors` in `src/lib/feedTriage.ts` from 58 to 45 lines (AUDIT-2.md #4)
- Extracted `anchorTextBlob` helper — combines visible text, aria-label, and title into a lowercase search blob
- No export, interface, or caller changes; all 12 feedTriage tests pass unchanged

### 2026-04-13
- Refactored `probeForWorkingFeed` in `src/lib/feedTriage.ts` from 55 to 43 lines (AUDIT-2.md #5)
- Extracted `buildAliveDiagnostics` helper — deduplicates identical 6-line diagnostics object in both return paths
- No export, interface, or caller changes; all 12 feedTriage tests pass unchanged

### 2026-04-13
- Audit cycle 3: confirmed all 5 AUDIT-2.md fixes resolved; ran fresh full-codebase scan
- Created AUDIT-3.md with 5 new top violations: uncaught `request.json()` in 3 routes, `fetchAllFeeds` 54-line triple-duty function, `middleware` 59 lines, `fetchOne` silent catch, async hooks lacking error handling
- 3 pre-existing (carried from prior notable mentions), 1 pre-existing (newly flagged middleware), 1 introduced during AUDIT.md Fix #1
- MANIFEST.md verified — no structural changes from AUDIT-2 fixes (all were internal refactorings with no export, file, or interface changes)
- Gotcha: `fetchAllFeeds` and `fetchOne` catch have been in Notable Mentions for two audit cycles without being fixed; promoted to top 5 this cycle

### 2026-04-13
- Wrapped `await request.json()` in try/catch in 3 POST handlers (AUDIT-3.md Violation #1)
- `src/app/api/auth/login/route.ts`: malformed JSON now returns 400 instead of unstructured 500
- `src/app/api/admin/site-auth/route.ts`: same fix
- `src/app/api/admin/sources/route.ts`: same fix
- No other logic changed; existing validation after parse is untouched

### 2026-04-13
- Added error handling to 3 async owner-panel hooks (AUDIT-3.md Violation #5)
- `src/components/owner-feeds/useOwnerAuth.ts`: wrapped `fetchSiteAuth` body in try/catch, errors logged via `console.error`
- `src/components/owner-feeds/useOwnerSources.ts`: wrapped `fetchSources` body in try/catch with `finally` for `setLoading(false)`, errors logged via `console.error`
- `src/components/owner-feeds/useOwnerCron.ts`: added `.catch()` to fire-and-forget `fetchSources()` call with detach comment
- No public API changes; network errors now log to console and fail gracefully to default state instead of crashing component tree

### 2026-04-13
- Added `logger.warn` to silent catch block in `fetchOne()` in `src/lib/feedFetcher.ts` (AUDIT-3.md Violation #4)
- Feed failures (DNS, timeout, TLS) now log source name, URL, and error via `logger` — previously invisible
- No behavior change — graceful degradation with `{ entries: [], ok: false }` preserved

### 2026-04-13
- Extracted deduplication logic from `fetchAllFeeds()` into module-private `deduplicateEntries` helper in `src/lib/feedFetcher.ts` (AUDIT-3.md Violation #2)
- `fetchAllFeeds()` reduced from 54 to 40 lines; deduplication logic unchanged, just relocated
- No export, interface, or behavior changes

### 2026-04-13
- Added CLAUDE.md 50-line exception comment to `middleware()` in `middleware.ts` (AUDIT-3.md Violation #3)
- Documents why the 59-line function is kept together: 5 route-class auth dispatch as single concern, intentional catch-block duplication for fail-closed safety
- No logic or structural changes

### 2026-04-13
- Memoized `CoffeeTableRow` with `React.memo` and stabilized `onSelectNote` with `useCallback` in `CoffeeTable.tsx`
- `src/components/coffee-table/CoffeeTableRow.tsx`: wrapped export in `memo()`
- `src/components/CoffeeTable.tsx`: added `useCallback` around `setFilterNote` passed as `onSelectNote`
- Prevents unnecessary re-renders of all 300+ rows on every filter/sort state change
- Note: `setFilterNote` is a `useState` setter (already stable), so `useCallback` is belt-and-suspenders here

### 2026-04-13
- Added `content-visibility: auto` and removed `transition-colors` from `<tr>` in `src/components/coffee-table/CoffeeTableRow.tsx`
- Browser now skips layout/paint for off-screen rows; CSS transition state tracking eliminated across 300+ elements
- No structural, prop, or logic changes — purely CSS-level performance fix

### 2026-04-13
- Reverted table virtualization (`@tanstack/react-virtual`) — caused layout thrashing under real usage
- `src/components/CoffeeTable.tsx`: removed `useVirtualizer`, `VirtualizedBody`, scroll container constraints; restored inline `<tbody>` with direct `.map()`
- `src/components/coffee-table/CoffeeTableHeader.tsx`: moved `bg-gray-50` back to `<tr>`, removed from individual `<th>` elements
- Removed `@tanstack/react-virtual` dependency from `package.json`
- CoffeeTableRow memoization (`React.memo`) and `content-visibility: auto` remain intact from earlier commits

### 2026-04-13
- Replaced batched-sequential feed fetching with sliding concurrency window in `src/lib/feedFetcher.ts`
- Added `fetchWithPool` helper (worker-pool pattern); replaced for-loop + `Promise.all` batches in `fetchAllFeeds()`
- Keeps exactly `FEED_CONCURRENCY` requests in flight; next feed starts the instant any single one completes
- No signature, return type, or dependency changes; all 5 feedFetcher tests pass

## 2026-04-13 — Return cached data immediately on manual refresh, fetch in background

- **Changed**: `src/app/api/coffees/route.ts` — forceRefresh now returns stale DB/cache data instantly and runs `fetchAllFeeds()` in background via `waitUntil` (falls back to fire-and-forget in local dev). Both `handleWithDb` and `handleWithoutDb` updated.
- **Changed**: `src/hooks/useCoffeeData.ts` — detects `meta.backgroundRefresh`, auto-refetches after 12s, exposes `isBackgroundRefreshing` state.
- **Changed**: `src/components/coffee-table/CoffeeTableFilters.tsx` — shows "Updating feeds…" indicator and disables refresh button during background refresh.
- **Changed**: `src/lib/types.ts` — added `backgroundRefresh?: boolean` to `ApiResponse.meta`.
- **Added**: `@vercel/functions` dependency for `waitUntil`.
- **Gotcha**: `handleWithoutDb` with `forceRefresh && !localCache` (first load) still does synchronous fetch — nothing stale to serve.

### 2026-04-13 — Filter stale entries in fetchAllFeeds
- Added 30-day cutoff filter in `src/lib/feedFetcher.ts` `fetchAllFeeds()` after deduplication, before sort
- Entries with unparseable dates are also excluded
- Prevents stale entries from being stored in DB or returned on the non-DB path
- DB-side filter in `getCoffees()` kept as defense-in-depth

### 2026-04-13 — Fix: normalize feed dates to ISO and clean non-ISO entries from DB
- **Root cause**: RSS dates stored as raw RFC 822 strings; SQLite string comparison against ISO `datetime()` output let all old entries pass the 30-day filter
- **Changed**: `src/lib/feedParser.ts` — both `parseAtomFeed()` and `parseRssFeed()` now convert `publishedAt` to ISO via `new Date().toISOString()` before setting the `date` field; `buildStableId` still uses raw string for ID stability
- **Changed**: `src/lib/db.ts` — `cleanOldEntries()` DELETE now includes `OR date NOT LIKE '20__-%'` to catch any legacy non-ISO dates on next cron run
- No schema changes, no new dependencies

### 2026-04-13 — Fix: run cleanup during manual refresh, not just cron
- **Problem**: `cleanOldData()` only ran in `/api/cron`; manual refresh via `?refresh=true` on `/api/coffees` never pruned stale entries, so old data lingered until the next daily cron run
- **Changed**: `src/app/api/coffees/route.ts` — added `cleanOldData` import from `@/lib/db` and `await cleanOldData()` call inside `handleWithDb`'s `scheduleBackground` callback, after `saveFeedHealth`
- No changes to `handleWithoutDb`, cron route, or `cleanOldData` itself

### 2026-05-12 — Strip HTML before running note heuristics
- **Symptom**: many Shopify feeds (Theory, ReAnimator, Black & White, Code Black, Olympia, etc.) showed no tasting notes on the public table, even when the feed clearly carried a `Tasting Notes:` block in its `<summary>`. Type, process, price, and image all extracted correctly — only notes were empty.
- **Root cause**: Shopify CDATA wraps every field label in `<strong>…</strong>`. After XML parsing the heuristic layer sees text like `<strong>Tasting Notes:</strong> Candied Lemon, Rose, Jasmine, Raspberry<br>`. The note-capture regex in `src/lib/heuristicsData.ts` (`/(?:tasting\s*)?notes?\s*(?:of|:|-)\s*([^.<\n]+)/gi`) deliberately excludes `<` so it cannot bleed across HTML tags — but the very next character after `:` is `<` (start of `</strong>`), so the `([^.<\n]+)` capture group never matches and the whole pattern fails. Confirmed against a verbatim Theory atom feed.
- **Changed**: `src/lib/feedParserHelpers.ts` — added `stripHtml(s)` (3-line pure helper: tags → space, collapse whitespace, trim). `src/lib/feedParser.ts` — wrapped the `allText` assignment in both `parseAtomFeed` and `parseRssFeed` with `stripHtml(...)`. Heuristics now operate on visible prose only.
- **Why this and not Jules's three remaining changes**: the bug is upstream of `filterNoiseTokens`, `collectNotesFromPatterns`, and `NOTE_PATTERNS`. Each of those changes would still hit the `<` boundary and short-circuit. HTML stripping obsoletes that whole line of work.
- **Untouched**: `extractImage` still operates on the raw entry object, so the `<img>` discovery path in `extractImageFromHtml` is unaffected. No changes to `heuristics.ts`, `heuristicsData.ts`, or `NOTE_WORDS`.
- **Tests**: `npm test` 195/195 (was 189). Added 5 unit tests for `stripHtml` and one integration test in `feedParser.test.ts` that runs a verbatim Theory `<entry>` (captured in `src/lib/__tests__/fixtures/realFeedSamples.ts`) through `parseAtomFeed` and asserts `Lemon`, `Rose`, `Jasmine`, `Raspberry`. `npx tsc --noEmit` clean.
- **Not fixed by this change**: feeds whose notes header has no `:`/`-` after it (e.g. Theory's `Dark Side of the Bloom` and `Tres Fuertes` use a bare `Flavor Notes\n…` followed by a newline). Accepted as a known limitation — 9 of 11 sampled Theory entries are recovered by this change, the remaining 2 fail for a separate orthogonal reason and don't justify further heuristic work without more evidence.

### 2026-05-12 — Revert PR #67 (broke 139 feeds)
- **Reverted commit**: `7a70316` (merged via PR #67 / `c1b31c6`). New revert commit on branch `claude/fix-broken-feeds-ebdj7`.
- **Why**: 139 feeds began failing after that change shipped. Dominant cause was the HTML scraping fallback added inside `fetchOne()` in `src/lib/feedFetcher.ts`: up to 5 extra outbound HTTP requests per feed per refresh, multiplied by `FEED_CONCURRENCY` feeds in flight. Bursty fan-out against shared Shopify CDN hosts pushed total per-feed work past upstream timeouts and triggered rate limiting that took out the parent feed fetch too. Secondary issues: `filterNoiseTokens` upper bound bumped 30→150 let long noise phrases through as "notes"; `collectNotesFromPatterns` rewritten as an O(segments × NOTE_WORDS) regex sweep with looser match semantics; and the `/similar\s*to\s*([^.<\n]+)/gi` pattern in `heuristicsData.ts` swallowed whole sentences.
- **Files restored**: `src/lib/feedFetcher.ts`, `src/lib/heuristics.ts`, `src/lib/heuristicsData.ts`, plus the three test files Jules retouched, README.md, and the prior DEVLOG entry (the 2026-05-11 entry above was added in the same commit and removed by the revert).
- **Test state after revert**: 187/189 passing. The 2 remaining failures (`heuristics.test.ts` "extracts subword flavors inside an explicit segment", `feedParser.test.ts` "extracts notes from description") are **pre-existing on `main`** — documented in the 2026-04-08 entry above — and were the real bug Jules was trying to fix. They are unrelated to the 139 feed failures.
- **Gotcha for the next attempt**: do not add per-entry product-page scraping inside `fetchOne`. If a Methodical-style fix is needed it must be (a) out of band from the feed fetch path, (b) per-host rate-limited, and (c) bounded in total wall time so it cannot extend a refresh cycle.

### 2026-09-11 — Make roaster renames safe in cleanDuplicateCoffees
- **Problem**: `buildStableId()` in `src/lib/feedParser.ts:21` hashes `roaster.trim().toLowerCase()` into every coffee id. `upsertCoffees` resolves conflicts on `id`, so renaming a feed source gives all of its coffees new ids. They insert as new rows and the old rows survive. `cleanDuplicateCoffees()` grouped on `(roaster, coffee, link, date)`, so the two rows landed in different groups and neither was removed. The same coffee stayed listed twice under two roaster names until it aged out on the 30-day cutoff.
- **Changed**: `src/lib/db.ts` — extracted the statement as exported `DEDUPE_COFFEES_SQL` and changed `GROUP BY roaster, coffee, link, date` to `GROUP BY coffee, link, date`.
- **Why dropping `roaster` is safe**: `link` is the product URL on the roaster's own domain, and `resolveAtomLink`/`resolveRssLink` fall back to the source's `website`, so it is never empty. No two distinct roasters in `data/sources.json` share a domain (verified: 0 duplicate hostnames outside the two same-roaster pairs). Two different roasters therefore cannot produce the same `link`.
- **Effect**: the stale row is removed on the next `cleanOldData()` run, which happens on cron and on manual refresh. Renames are now safe permanently, not just for one planned cleanup.
- **Tests**: `src/lib/__tests__/db.test.ts` — 4 new cases run `DEDUPE_COFFEES_SQL` against a real in-memory SQLite (`createClient({ url: "file::memory:" })`) rather than asserting on the SQL text: rename duplicate is removed, same coffee name across two roasters is kept, same coffee on two dates is kept, clean table is a no-op. Confirmed all 4 describe behaviour the old query got wrong. `npm test` 199/199 (was 195). `npx tsc --noEmit` clean.
- **Gotcha**: the test imports `createClient` from `@libsql/client`, not `@libsql/client/web`. The `/web` build is HTTP-only and rejects `file:` URLs, so it cannot open an in-memory database.

### 2026-09-11 — Footer component with optional tip link
- **Changed**: `src/components/CoffeeTable.tsx` — replaced the bare `<p>CoffeeRadar v1</p>` at the bottom with `<Footer />`.
- **Added**: `src/components/Footer.tsx` (26 lines) — renders the version line always, and a tip sentence only when `NEXT_PUBLIC_TIP_URL` holds a valid https URL. Markup follows section 1b of the design handoff. No new Tailwind colors; all classes already appear elsewhere in the app.
- **Added**: `src/lib/tipUrl.ts` — `getTipUrl(raw: string | undefined): string | null`. Takes the raw value as an explicit argument rather than reading `process.env` in a default parameter, so the function stays pure and the env read sits at the component edge.
- **Why the `try/catch` is not a swallowed error**: `new URL()` throws on any unparseable string, and unparseable is precisely the case to reject. Comment in the file states this.
- **Added**: `src/lib/__tests__/tipUrl.test.ts` — 6 cases: https passes; http, `javascript:`, unparseable text, `undefined`, and empty string all return null.
- **Changed**: `.env.example` and `README.md` — documented `NEXT_PUBLIC_TIP_URL`, plus `CRON_SECRET`, which `src/app/api/cron/route.ts:11` reads but neither file mentioned.
- **Gotcha**: the literal text `process.env.NEXT_PUBLIC_TIP_URL` must stay inside `Footer.tsx`. Next.js inlines `NEXT_PUBLIC_*` vars into the client bundle by string-replacing that exact expression at build time, so passing the name through a variable or destructuring it would yield `undefined` in the browser.
- **Verified**: dev server with the var unset renders the version line alone; with `https://ko-fi.com/coffeeradar` it renders the full sentence and link. `npm test` 205/205 (was 199). `npx tsc --noEmit` clean.
- **Not done**: no render test for `Footer.tsx`. `vitest.config.ts` uses `environment: "node"` and only collects `src/**/*.test.ts`, and jsdom, happy-dom, `@testing-library/react` and `@vitejs/plugin-react` are all absent. Adding four dev dependencies to cover a 26-line presentational component is not worth it; the logic lives in `tipUrl.ts`, which is tested.

### 2026-09-11 — Roasters A–Z index, and fix the page's DB bootstrap
- **Bug fixed**: `src/app/roasters/page.tsx` imported `getFeedSources`/`hasTurso` straight from `@/lib/db` and read `data/sources.json` itself, bypassing `src/lib/sourceStore.ts`. It therefore never ran `initDb()`, and its `loadRoasters()` had no `try/catch`. On a Turso deployment where `/roasters` was the first route hit in a cold process, the query ran against a schema that might not exist yet and the throw surfaced as an uncaught 500. The `if (sources.length > 0)` guard only covered an empty result, not an error. The page now calls `listEnabledMasterSources()`, which memoizes `initDb()` through `ensureInit()`.
- **Changed**: `src/app/roasters/page.tsx` — down to 18 lines. Keeps the auth guard and `force-dynamic`, drops `loadRoasters()` and the `seedSources` import, hands sources to `<RoasterIndex />`. No `try/catch` added on purpose: a real DB failure should surface, per the fail-fast rule in CLAUDE.md.
- **Added**: `src/lib/roasterSummary.ts` — `summarizeRoasters()`, `countActive()`, `groupLetter()`, `groupByLetter()`. Pure, no React.
- **Added**: `src/components/RoasterIndex.tsx` (client), `src/components/roasters/LetterGroup.tsx`, `src/components/roasters/RoasterPanel.tsx`. Split three ways to keep the components small. Markup follows section 4a of the design handoff.
- **Added**: `formatHostname()` to `src/lib/formatters.ts`, replacing the unguarded inline `new URL(r.website).hostname` the old page used. Returns `""` rather than throwing during render.
- **`RoasterSummary` carries `url`, not just `name`**: two sources can share a name (Blueprint Coffee and Oddly Correct are each registered twice with different feed URLs). Keying React children and the open-panel state on `name` would give duplicate keys and open both panels on one click. `url` is unique across all 310 entries. Verified in the browser: clicking one of the two Blueprint entries opens exactly one panel.
- **`active` does no date arithmetic**: `fetchAllFeeds()` and `getCoffees()` already cut everything older than 30 days, so "released something in the last 30 days" is the same set as "has any coffees". `countActive` is `count > 0`. Comment in the file says why, so nobody adds dead date-comparison code later.
- **Memoized**: `summarizeRoasters` joins 310 sources against every coffee and sorts each match. Without `useMemo` it reran on every panel open and close. This repo already reverted table virtualization for performance, so the bar is real.
- **Kept the A–Z jump nav** that prototype section 4a has and the handoff spec dropped. 310 names on one page need it. `#` is not usable as a URL fragment, so `letterAnchorId()` maps it to `letter-num`.
- **Deviation from the handoff**: the handoff said to hardcode the "Suggest a roaster" address, with the owner supplying it. No address was supplied, so the link reads `NEXT_PUBLIC_SUGGEST_EMAIL` and is hidden when unset, matching the tip-link pattern from the previous entry. This avoids shipping either an invented address or a dead link. Swap it for a literal if preferred.
- **Tests**: `src/lib/__tests__/roasterSummary.test.ts` (19 cases) and 5 new `formatHostname` cases. `npm test` 229/229 (was 205). `npx tsc --noEmit` clean. `npm run build` clean; `/roasters` is 14 kB, 101 kB first load.
- **Browser verification**: drove the page with Playwright against a stubbed `/api/coffees` (all 310 real feeds are unreachable from this sandbox, so the API falls back to 5 demo coffees under a roaster that is not in the source list). 19 checks pass: subtitle count, merch excluded, case-insensitive join, newest-first ordering, open/close by name and by the close control, one panel for a duplicate name, inactive names render as outbound links, letter nav scrolls, no horizontal scroll at 1280px or 400px, dark mode. Playwright was installed in a scratch directory, not added to `package.json`.
- **Gotcha**: `/opt/pw-browsers` carries chromium build 1194 but a fresh `npm install playwright` expects 1243. Launch with `executablePath: "/opt/pw-browsers/chromium-1194/chrome-linux/chrome"` instead of running `playwright install`.
- **Gotcha**: the roasters page renders `…` for the active count during SSR because `useCoffeeData` fetches client-side. Any browser assertion has to wait for that to resolve; `waitUntil: "networkidle"` alone is not enough.
- **Docs**: `MANIFEST.md` and `README.md` had drifted. Both now list `/roasters`, the new components, and `formatters.ts`'s full export set (it listed only `timeAgo()` while also exporting `formatDate()`). `useCoffeeData` was already listed in a later section of both files, so the entries added here were removed again to avoid duplicates.

### 2026-09-11 — Roaster name cleanup in data/sources.json
- **Changed**: `data/sources.json` — 32 `name` fields. No `url` or `website` touched (verified by diffing both lists before and after). Still 310 entries; diff is 32 insertions, 32 deletions, every line a `"name"` key.
- **Breakdown**: 18 case-only renames (the lower-cased name is unchanged, so `buildStableId` produces the same coffee ids and rows update in place) and 14 that change the words (new ids; the old rows now clear on the next `cleanOldData()` run thanks to the dedupe fix in the earlier entry today).
- **Held back by the owner, deliberately kept as-is**: `SEY COFFEE`, `GLITCH COFFEE & ROASTERS`, `ONIBUS COFFEE`, `PERC COFFEE`, `SUMP COFFEE` are real brand stylings, not scrape artifacts. `goodboybob` also kept.
- **Not done, per the handoff's instruction**: nothing decoded for `&amp;`. The file contains zero HTML entities (`grep -c "&amp;"` returns 0). The 13 raw `&` characters remaining in names are correct and were left alone (there were 14 before the `Coffee, Matcha, & More - Academic Coffee` rename dropped one).
- **Corrections to the handoff's rename list**: it named 6 storefront cases; there are 10. It missed `Our Coffees` (the roaster is Ally Coffee; the name was a bare page heading), `Shop – Handlebar Coffee Roasters` and `Tuotteet – Slurp` (both use an en dash, so a `" - "` rule misses them), and `Tony's Coffee - Online Store`. Its blanket "all-caps to title case" rule would also have damaged the five brand stylings above, and its "contains Shop" rule would have flagged `Macondo Coffee Shop` and `Workshop Coffee`, which are correct.
- **Still open**: `Seth Taylor: Coffee By Design` needs an owner call on which half is the roaster. `Blueprint Coffee` and `Oddly Correct` are each registered twice with different WordPress feed endpoints and double-post every coffee; the owner removes the failing one in `/owner/feeds` using the health dot.
- **Production**: the seeded `feed_sources` table ignores later edits to this file (`seedFeedSources()` early-returns once any row exists), so these renames reach production only via `POST /api/admin/sources` with `action: "add"`, which upserts on `url` and overwrites `name`. Three traps when doing that: `website` must be resent or it is overwritten with the feed URL; the handler hardcodes `enabled: true`, so a disabled source is silently re-enabled; and the url must match byte for byte, including the trailing slash on the Sey Coffee feed.

### 2026-09-11 — Fix: guarantee feed entry links are roaster-specific
- **Regression this fixes**: the dedupe change earlier today (`GROUP BY coffee, link, date`) was justified by a comment claiming `link` is always a URL on the roaster's own domain. That claim was false, and the grouping could delete a different roaster's row.
- **Root cause**: `src/lib/feedParser.ts` RSS path used `String(item.link ?? website)`. `??` only catches `null`/`undefined`, so `<link></link>` left `link` as `""`, and an object-valued link produced `"[object Object]"` — both identical across every roaster that hit them. `resolveAtomLink` had the same hole: `String(rawLink["@_href"] ?? fallback)` yields `""` for an empty `href`. `date` degrades the same way, since `isoDate` is `""` for an unparseable `pubDate`. Two roasters with degenerate links, a same-named coffee and an unparsed date therefore landed in one group and `cleanDuplicateCoffees()` deleted one. 96 of the 310 sources are RSS.
- **Why not revert**: `buildStableId()` hashes `roaster` **and** `link`, so those same two entries already produced the same id and silently overwrote each other through `ON CONFLICT(id)`. Reverting the GROUP BY would have left that path broken. Both failures share one cause — `link` was allowed to degrade — so fixing the link fixes both, and renames stay safe.
- **Changed**: `src/lib/feedParserHelpers.ts` — new `resolveLink(raw, website)`. Accepts a string, an object with `@_href`, or an array of either; anything that is not a usable http(s) URL falls back to `website`, which is unique per roaster. `src/lib/feedParser.ts` — deleted the module-private `resolveAtomLink` and routed both `parseAtomFeed` and `parseRssFeed` through the shared helper. `src/lib/db.ts` — corrected the comment above `DEDUPE_COFFEES_SQL` to name what actually enforces the invariant, with a warning not to weaken the fallback.
- **Tests**: 9 unit cases in `feedParserHelpers.test.ts` (empty element, missing, object with no usable href, empty `@_href`, relative and `javascript:` strings, array with nothing usable, and two roasters never sharing a fallback) plus 3 integration cases in `feedParser.test.ts` running degenerate feeds through both parsers. Verified each case fails against the old implementation before keeping it: the old RSS path returns `""`, `"[object Object]"` and `"/p/1"` for those inputs, and two roasters both get `""`.
- **`npm test` 241/241 (was 229). `npx tsc --noEmit` clean. `npm run build` clean.**
- **Migration effect, wider than first written here**: I originally recorded this as affecting only entries with an empty link. Diffing the old and new resolvers across all 11 input shapes shows **10 change behaviour** — 8 on the RSS path, 2 on Atom:

| Path | Input | Old value | New value |
|---|---|---|---|
| RSS | object with an absolute `@_href` | `"[object Object]"` | the real product URL |
| RSS | array of link objects | `"[object Object],[object Object]"` | the real product URL |
| RSS | relative string (`/products/x`) | `"/products/x"` | the source website |
| RSS | empty `<link></link>` | `""` | the source website |
| RSS | object with no usable href | `"[object Object]"` | the source website |
| Atom | object with a relative `@_href` | `"/products/x"` | the source website |
| Atom | object with an empty `@_href` | `""` | the source website |

  Every change is broken-to-correct, and the two `"[object Object]"` rows mean those feeds' product links never worked in the UI at all. But `buildStableId` hashes the link, so every changed link gives that coffee a new id: affected feeds insert fresh rows alongside the old ones and the coffee appears twice.
- **Correction to what this entry first claimed**: those duplicates are **not** cleared by the next `cleanOldData()` run. `cleanDuplicateCoffees` groups on `(coffee, link, date)`, and `link` is exactly what changed, so the old and new rows land in different groups and the dedupe pass sees two distinct coffees. They clear only when the old row passes the 30-day cutoff in `cleanOldEntries`. Expect a one-time duplicate window of up to 30 days on affected feeds, not one cron cycle. Unaffected: the 213 Shopify `.atom` sources, which always emit an absolute `href`.
- **How this was caught**: an adversarial review of the branch. Three independent lenses flagged `src/lib/db.ts` and I confirmed it by reading the parser. The original dedupe commit and its DEVLOG entry both asserted the invariant instead of checking it.

### 2026-09-11 — Act on the adversarial review of the roasters branch
An 8-lens adversarial review raised 32 findings; each went to 3 independent skeptics. 11 survived, 18 were refuted, 3 were doc claims I checked by hand. Applied below. Refutations that turned on "this file is not in `git diff origin/main..HEAD`" were discounted: PR #72 merged mid-review, which moved those files onto main and made the scope test meaningless, not the findings wrong.

- **`useCoffeeData` stored error responses as data** (root cause, found while testing the fix below). The hook checked only for 401 and then parsed any response body, so a 500 called `setData({})`. `data` became truthy with `data.coffees` undefined. Added `if (!res.ok) throw` so the existing catch keeps the last good payload. This also protects `CoffeeTable.tsx:33`, which does `data.coffees.filter(...)` and would have thrown on `{}`.
- **`RoasterIndex` reported "0 released something in the last 30 days" on a failed fetch.** Replaced the nested ternary (banned by CLAUDE.md) with `subtitle()`, which has three explicit branches: a real count, "Loading recent releases…", and "Recent releases could not be loaded." It never states a count it does not have.
- **`groupByLetter` could emit two blocks for one letter.** It compared each entry against the previous one, so any disagreement between sort order and block order opened a duplicate block — a duplicate React key and an ambiguous DOM id that the letter nav links to. Now keyed by letter in a Map, so a repeat is impossible regardless of sort order. `groupLetter` also strips diacritics, since `localeCompare` with sensitivity "base" sorts "Ámbar" among the A names while `/[A-Z]/` grouped it under "#". The test is anchored because uppercasing one character can produce two ("ß" → "SS").
- **Contrast.** Inactive roaster names were 2.54:1 in light and 4.16:1 in dark; letter headings 1.47:1 and 2.66:1; four `text-gray-500` classes had no `dark:` counterpart, leaving 12–13px text at 3.94:1. All measured, all below the 4.5:1 AA threshold. Moved to `text-gray-500 dark:text-gray-400` (4.83:1 and 7.93:1). `gray-500` is the lightest stock Tailwind grey that passes on white, so this is as close to the handoff's faint look as AA allows — the letter headings are visibly heavier than the prototype's.
- **Letter headings are now `<h2>`** rather than `<span>`. They are the landing targets for the letter nav.
- **Name buttons are proper disclosures**: `aria-expanded` plus `aria-controls` pointing at the panel's new id.
- **`RoasterIndex` was 60 lines**, over the CLAUDE.md limit, and my previous entry claimed the opposite. Extracted `IndexHeader` and `subtitle`; the component is 37 lines and the false claim is corrected above.
- **Docs**: README's suite list was missing four files; MANIFEST's `db.ts` row omitted `DEDUPE_COFFEES_SQL` and its `feedParserHelpers.ts` row omitted `resolveLink()`; the ampersand count in an earlier entry said 14 when the `Academic Coffee` rename had made it 13.

**Deliberately not changed**, refuted 3-0 with reasons I checked:
- Panel close button hit target (~21×16px, under WCAG 2.2 AA's 24×24). Re-clicking the roaster name closes the panel and is a full-width target, which satisfies SC 2.5.8's equivalence exception.
- `NEXT_PUBLIC_SUGGEST_EMAIL` unvalidated in a `mailto:` href. The scheme is pinned by the literal prefix and React escapes the attribute, so unlike `NEXT_PUBLIC_TIP_URL` — where the env value *is* the whole URL and could be `javascript:` — there is no failure class to guard.
- Three tests called non-discriminating. I had already checked each against the pre-change implementation.

**Tests**: `npm test` 247/247 (was 241). `npx tsc --noEmit` and `npm run build` clean. Browser pass: 11 checks covering aria-expanded round-tripping, unique letter ids, every nav anchor resolving, and the failed-fetch subtitle never claiming a count.

**Gotcha**: two of my own browser assertions failed first time and both were the test's fault, not the code's. One used roaster `"Luna"` where the source is `"Luna Coffee"` — the join is exact after normalizing, which is intended. The other expected 2 active roasters while `Blueprint Coffee` is registered twice and so matches twice. Check fixture names against `data/sources.json` before believing a count assertion.

### 2026-09-11 — Rename Seth Taylor: Coffee By Design
- **Changed**: `data/sources.json` — `Seth Taylor: Coffee By Design` to `Seth Taylor`. One `name` field; 310 entries, no `url` or `website` touched.
- **Why**: the feed is on sethtaylor.ca, and Coffee By Design is a separate roaster in Maine, so the second half was a scraped tagline rather than part of the business name. Owner confirmed.
- **Class**: changes the lower-cased name, so the coffees it has already stored get new ids and the old rows clear on the next `cleanOldData()` run. This is the 33rd rename; 32 landed earlier today.
- `npm test` 247/247, `npx tsc --noEmit` clean.

### 2026-09-11 — Audit of this session's shared-code changes, and defer roaster-name hygiene
- **Why**: the owner asked whether the roasters work had introduced other cascade risks like the dedupe bug, and asked that roaster-name hygiene be designed as its own module rather than bolted onto existing code.
- **Audited**: all 19 files changed against pre-#72 `main`. Only two alter behaviour existing features depend on. Both verified empirically rather than reasoned about.
- **`src/hooks/useCoffeeData.ts` — clean.** `if (!res.ok) throw` is shared by `CoffeeTable` and `RoasterIndex`, and only `/roasters` had ever been tested. Browser-checked the home page on both paths: 7 assertions, 0 JS errors, renders with data and survives a 500. The change removes a latent crash — `CoffeeTable.tsx:33` does `data.coffees.filter(...)`, which threw on the `{}` the old code stored from an error response.
- **`resolveLink` — sound, but its migration effect was understated.** Corrected in the entry above: 10 of 11 input shapes change, and the resulting duplicates age out over 30 days rather than being swept by the next dedupe run.
- **No second bug found.** No code changes in this entry; both items above are documentation.
- **Added**: `docs/roaster-name-hygiene.md` — handoff note for a future session. Records the problem, the 33 names and 6 deliberate keeps already decided, five ruled-out approaches with the reason each fails, the owner's constraints, and the open design questions.
- **Deferred deliberately**: no naming code this session. Three designs were proposed and two withdrawn after reading the source, which is a signal the problem needs its own session rather than a fourth attempt at the end of this one.
- **Gotcha for whoever picks it up**: three of the obvious fixes are wrong for non-obvious reasons. Deleting the `count > 0` guard in `seedFeedSources` updates nothing, because the statement beneath it is `INSERT OR IGNORE`; and without that guard, sources deleted in `/owner/feeds` come back on the next cold start. `INSERT ... ON CONFLICT DO UPDATE` has the same resurrection problem. Details in the doc.
- `npm test` 247/247, `npx tsc --noEmit` clean. Markdown-only changes.

### 2026-09-16 — Review of the roasters push (PRs #72 and #73): no fatal errors; boundary and length fixes
- **Reviewed**: every file in `c383092..bdc8fd0` and the PR #72 diff beneath it, against CLAUDE.md. Before any change: `npm test` 247/247, `npx tsc --noEmit` and `npm run build` clean. `data/sources.json` parses, 310 unique urls, no host shared by two different roasters. No fatal error found.
- **Fixed, `src/lib/feedParserHelpers.ts`**: `resolveLink` collapsed a relative href to the source website. Two products in one feed with relative links then shared a link; with the same title and date they also shared a coffee id, so the second overwrote the first on insert and the dedupe pass grouped them. A relative path now resolves against the website with `new URL(href, website)`, which keeps it on the roaster's domain and distinct per product. An absolute http(s) string is still returned byte for byte, so no existing id changes. A link element with attributes (`#text` beside `@_rel`) is read too; the old code gave it the website. Non-http(s) schemes still fall back.
- **Fixed, `src/hooks/useCoffeeData.ts`**: PR #73 rejected non-2xx responses but still called `setData(json)` before reading `json.meta`, so a 200 whose body is not the API contract was stored and then threw. New `src/lib/apiResponse.ts` `readApiResponse()` checks status and shape at the boundary, and the hook stores only what passes. The 12-second follow-up fetch had an empty catch; it now logs. The hook was 57 lines and is 47.
- **Fixed, `src/lib/feedFetcher.ts`**: `fetchAllFeeds` was 78 lines and swallowed a `getFeedHttpMeta` failure without a log. Extracted `loadHttpMeta()` (logs, then falls back to unconditional fetches) and `recentNewestFirst()`. 46 lines now, behaviour unchanged, the 11 existing cases pass untouched.
- **Docs**: README listed `feedParserHelpers.test.ts` twice; merged. MANIFEST and README gain `apiResponse.ts`. The `db.ts` comment above `DEDUPE_COFFEES_SQL` names the relative-path rule.
- **Tests**: `npm test` 258/258 (was 247). 7 new `resolveLink` cases, 3 parser integration cases including two same-titled products with different relative links keeping distinct ids, 4 `readApiResponse` cases. `npx tsc --noEmit` and `npm run build` clean.
- **Browser verification**: Playwright 1.56 (global install) against `next start` with `/api/coffees` stubbed, chromium at `/opt/pw-browsers/chromium-1194/chrome-linux/chrome`. 14 checks pass: home renders from a valid payload; survives a 500 and a malformed 200 with 0 page errors and one logged warning each; keeps its rows when the post-refresh follow-up returns 500, and logs it. `/roasters` reports "could not be loaded" on a 500 and opens a panel with `aria-expanded` on a valid payload.
- **Migration effect**: none for feeds with absolute links, which includes all 213 Shopify `.atom` sources. A feed with relative links moves from the website to the resolved product URL, a second id change for it after PR #73, with the same 30-day duplicate window. Likely none in the current list: RSS links are absolute by convention and the WordPress and Squarespace generators emit absolute links.
- **Pre-existing, not changed** (none touched by the push): functions over 50 lines in `CoffeeTable` (133), `CoffeeTableFilters` (99), `CoffeeTableRow` (77), `LoginForm` (74), `SiteAccessControl` (53) and `handleWithDb` (51); the nested ternary at `CoffeeTable.tsx:102`; bare `console.error` in three owner-feeds hooks. `middleware` (59) carries the documented exception comment. The five components have no render-test harness, so splitting them is its own task with browser verification.
- **Gotcha**: keep the absolute pass-through in `absoluteHref` as a plain string return. Running an absolute link through `new URL().href` normalises it (trailing slash on a bare origin, percent-encoding), which would change every hashed coffee id.

### 2026-09-16 — Ko-fi tip link: home header link and owner toggle
- **Changed**: new `src/components/TipLink.tsx` (header treatment plus the `TipLinkTreatment` the admin preview reuses), `src/components/owner-feeds/TipLinkControl.tsx` and `useOwnerTipLink.ts` (Tip Link card under `SiteAccessControl`), `src/app/api/admin/tip-link/route.ts`, `src/lib/tipLink.ts` (gate and input validation), `src/lib/tipLinkStore.ts` (persistence). `CoffeeTable`, `RoasterIndex` and `Footer` now take a resolved `tipUrl`; `page.tsx` and `roasters/page.tsx` resolve it server-side. `db.ts` gains `dbGetSettings()`, `dbSetSetting()` and `ensureDbInit()`. No new dependency, no third-party script, no Ko-fi asset: the link is a plain anchor.
- **Persistence: Option A from the handoff.** Option B (env var only) deletes the admin card, which was half the ask. The `site_settings` key/value table was already in `SCHEMA_DDL` and unused, so this needed no migration. `NEXT_PUBLIC_TIP_URL` stays the default when no row exists, and the literal stays in `tipLinkStore.envDefaults()`, so a deployment that never opens the card keeps its footer line.
- **One gate, `resolveTipUrl()`**: toggle first, then `getTipUrl()`. `TipLink` and `Footer` render what they are handed and never re-check the protocol. Turning the link on with a URL that `getTipUrl()` rejects returns 400 instead of storing a setting that would look saved and show nothing.
- **Found and fixed while verifying: the tip button overflowed the page on phones.** The design keeps the button below `sm` and hides only the question text, but the header group is then 462px wide in a 390px viewport, so the whole page scrolled sideways. Measured with the link off for comparison: 390px, no scroll. The header row is now `flex-wrap` with `gap-y-3`, which drops the controls to a second line on phones and changes nothing at or above `sm`. The design prototype has no media query, so this case was never in it.
- **Gotcha: the no-Turso fallback has to live on `globalThis`.** With a module-level variable, toggling off hid the link on `/` but not on `/roasters`: the dev server compiles each route into its own module instance, so each route had its own copy. Curl across both pages caught it. With Turso both routes read the same row, so the bug only bites local runs, which is exactly where the card gets exercised.
- **Pre-existing, not fixed, needs a decision: `middleware.ts` is not in the build.** Next.js looks for it beside the `app` directory, which here is `src/`, so the root-level file is ignored. `.next/server/middleware-manifest.json` has `"middleware": {}` and the build prints no middleware line. Unauthenticated `GET /owner/feeds`, `/api/admin/sources`, `/api/admin/site-auth` and `/api/admin/tip-link` all returned 200 locally. The new route is guarded the same way its siblings are, which is to say not at all right now. The fix is `git mv middleware.ts src/middleware.ts`, but that turns on login for every visitor the moment it ships, so it is the owner's call and its own change.
- **Tests**: `npm test` 272/272 (was 258). New `tipLink.test.ts` covers the gate, including toggle-off beating a valid URL, and every rejection branch of `validateTipLinkInput`. New `tipLinkStore.test.ts` covers the env default and the write-then-read path without Turso. `npx tsc --noEmit` and `npm run build` clean.
- **Browser verification**: Playwright (global install) against `next dev`, chromium at `/opt/pw-browsers`. Header and card captured in light and dark. Toggling off removed the header link, the home footer line and the `/roasters` footer line. Switching on with an empty URL reverted the switch to Hidden and surfaced "The tip link needs an https URL before it can be turned on." At 390px the question text is hidden, the button renders, no horizontal scroll.

### 2026-10-29 — Mobile responsive pass
- **Changed**: class changes plus one `globals.css` rule, in 10 files. No new files or props.
  - Home table: below `lg` each row is a card and the header is a wrapping sort bar. At `xl` and up the table is unchanged. From `lg` to `xl`, long roaster names can wrap so the table fits.
  - Home filters: no longer 5 stacked controls below `sm` and one cramped row from `sm` to `md`. (Reworked in the next entry.)
  - Owner header and tip preview wrap. Quick Add and Tip Link inputs have `min-w-0`. Manual Add stacks until `lg`.
  - Roaster panel header wraps, so the name is no longer cut to "Bluepr…" at 360px.
  - `globals.css`: fields are 16px below `sm`, so iOS Safari does not zoom in on focus.
- **Why**: the table needed 1012px. On a 390px phone only image, date and roaster showed, and coffee, notes and price were off to the side. `/owner/feeds` scrolled sideways at 320px and at 640 to 768px.
- **Verified**: Playwright against `next start` with `/api/coffees` stubbed, at 320, 360, 390, 640, 768, 1024 and 1400px on `/`, `/roasters`, `/login` and `/owner/feeds`. All 28 combinations have no page overflow and no inner table scroll (before: the table scrolled at every width up to 1024; owner overflowed at 3 widths). At 390px: sort, note filter, loading skeleton and empty state work. Light and dark checked. `npm test` 272/272, `npx tsc --noEmit` and `npm run build` clean.
- **Gotcha**: dropping `whitespace-nowrap` on the roaster cell fixed the 1024px overflow, but long names then wrapped on desktop too. Table auto layout squeezes every column that can wrap. `xl:whitespace-nowrap` keeps desktop at 1280px and up as it was.

### 2026-10-29 — Mobile pass: act on an adversarial review
- **Review**: 5 independent finders (phone layout, desktop regression against `8bf2ee2`, other pages, accessibility, code). 27 raw findings, 20 after dedupe. Each was reproduced by one verifier and scoped by another. 18 confirmed, 2 dropped as intended behaviour.
- **Caused by the first pass, fixed**:
  - A coffee or roaster name with no spaces ran past the card edge below `lg` and could not be reached. The row now has `max-lg:[overflow-wrap:anywhere]`.
  - Removed `content-visibility: auto` from the row. Containment does not apply to `display: table-row`, so the 2026-04-13 entry's "browser skips off-screen rows" never held. The flex cards switched it on, and the 56px size hint against cards 80-245px tall made the page grow while scrolling (`scrollHeight` 26095 to 41967 at 390px over 300 rows).
  - Chromium keeps table roles on block and flex table elements. With `hidden` cells, screen readers heard 6 column headers over rows of 5 to 8 cells, so cells were read under the wrong header. Below `lg` the image and Notes headers and empty cells are now `sr-only`.
  - The roaster panel close button wrapped alone to the left. The hostname link and the button are now one right-aligned group, which also removed a template-literal `ml-auto` toggle.
  - Half-width filter selects cut "All Processes" at 320px. The filters now wrap with `grow`: a control drops to the next line before its text is cut. Nowrap row at `lg` and up, the same breakpoint as the table.
  - Rows with no notes kept an empty flex line. The notes wrapper renders only when notes exist.
- **Pre-existing on phones, fixed**: sort headers were clickable `th` elements with no keyboard access; they are now buttons (`SortableTh`). Long site usernames and the Add User form overflowed. Owner source rows gave names 78-148px; below `sm` the name now takes a second line. The panel name and meta line were truncated at 320px. Letter-nav links were 19x20px tap targets. "Updating feeds…" squeezed the search box in the `md` row; it moved to the meta line. The roasters subtitle touched the letter nav when there is no suggest link.
- **16px field rule**: now `max(16px, 0.875rem)`, so a larger user default font size wins, and it also applies on `(pointer: coarse)` for landscape phones.
- **Verified**: 28/28 page and width combinations with no overflow, sort and note filter at 390px, no roaster wrap at 1280 and 1400. `npm test` 272/272, `npx tsc --noEmit` and `npm run build` clean.
- **Re-verify**: a second workflow (4 checkers, a skeptic per issue) confirmed all 18 fixes with measurements. At 1280px and up the four pages are pixel-identical to `8bf2ee2`, apart from the moved "Updating feeds…" label and 32px-tall Visit and Remove targets. It found 4 more problems, all fixed:
  - Tapping "Show Merch" shortened its label, the wrapped row reflowed, and Refresh moved under the finger, so a second tap refreshed. The toggle now has `max-lg:min-w-[7rem]`, which fits both labels. Tap-tested every 5px from 320 to 1023: no reflow.
  - With touch, the 16px selects squeezed the search box to 152px at 768. The filters now wrap until `lg`, so search has its own line there.
  - With touch at desktop widths, the selects grew to 44px beside a 42px search box. The search wrapper is now `flex`, so the input stretches to the row.
  - Removed a redundant `min-w-0` on the site-user block.
- **Deferred, on purpose**: unspaced names can still widen the desktop table (pre-existing, synthetic data only), and the touched components are still over the 50-line limit, as before this work.
- **Gotcha**: a wrapping row whose items change width on tap can move a different control under the finger. Give a toggle whose label changes a min width that fits every label.
- **Gotcha**: on mobile table markup, hide cells with `sr-only`, not `hidden`. `display: none` removes a cell from the accessibility tree and shifts every later cell under the wrong header.
- **Gotcha**: content-visibility needs a size hint near the real height. A wrong hint is worse than none: the scrollbar moves while the user reads.

### 2026-12-07 — Guard the owner area: move middleware into src/
- **Changed**: `git mv middleware.ts src/middleware.ts`. New `src/lib/safeRedirect.ts`; `src/app/login/page.tsx` sends the user only to a same-origin path after login. New tests `middleware.test.ts` (file location plus owner, cron, login and visitor routes) and `safeRedirect.test.ts`. README, MANIFEST and the tip-link route comment now name `src/middleware.ts`.
- **Why**: Next.js 14 looks for middleware only beside the app directory, which is `src/`, so the root file never ran (`node_modules/next/dist/build/index.js:476-488`). The production build log for `dpl_Di9ixDmgdqC8N6bJKzVzw135hTZJ` has no `ƒ Middleware` line. The file has been at the root since commit `f828136`, so `/owner/*` and `/api/admin/*` have never had a guard in production. Owner confirmed `/owner/feeds` opened with no password prompt. Tested locally against a production build: an anonymous `add_user` on `/api/admin/site-auth` created a working visitor login, and `add_user` with the owner's username locked the owner out of `/login` (`siteAuthStore.ts:65-86`).
- **Correction to the 2026-09-16 entry**: the move does not "turn on login for every visitor". Visitor login was already enforced inside `page.tsx`, `roasters/page.tsx`, `/api/coffees` and `/api/sources`. The visible changes for a visitor with no session are that `/login` now carries `?redirect=`, and an unknown path redirects to `/login` instead of returning 404.
- **Effect**: anonymous requests to `/owner/*` and `/api/admin/*` get 401 with a Basic challenge. If `OWNER_USERNAME` or `OWNER_PASSWORD` is missing in an environment, those routes return 503, so the owner area stays closed.
- **Gotcha**: the middleware file location is a contract with the framework, and no type check or route test catches a wrong location. `middleware.test.ts` asserts the location directly.

### 2026-12-07 — Run cron button: stop depending on CRON_SECRET
- **Changed**: new `src/lib/refresh.ts` `runRefresh()` holds the refresh that `/api/cron` ran inline. New `POST /api/admin/refresh` calls it behind the owner Basic Auth. `useOwnerCron.ts` calls that route and resets the button in `finally`, so a non-JSON reply no longer leaves it stuck on "Running cron job...". `/api/cron` now logs failures before returning 500.
- **Why**: the button called `/api/cron` with no bearer token, so it returned 401 whenever `CRON_SECRET` was set. The browser cannot hold that secret.
- **Tests**: `refresh.test.ts` pins the call order and the summary keys. `npm test` 293/293, `npx tsc --noEmit` clean.

### 2026-12-07 — Keep every captured coffee; show only the last 30 days
- **Changed**: `src/lib/db.ts` — deleted `cleanOldEntries()`, so coffee rows are no longer deleted for age or for a non-ISO date. `getCoffees()` now runs exported `RECENT_COFFEES_SQL`: ISO-dated rows released in the last `RELEASE_WINDOW_DAYS` (new constant, 30), newest first. `cleanOldData()` keeps the duplicate removal and the feed-result pruning and drops its `coffees` count, so `/api/cron` no longer returns `cleanedCoffees`. `fetchAllFeeds` uses the same constant for what a refresh captures.
- **Why**: owner wants to keep the data for analysis, while the site still shows only recent releases. Search, filters and `/roasters` read the same `/api/coffees` payload, so they inherit the window with no client change.
- **Display rule**: the release date (`date`) alone decides visibility. The old query also required `created_at` in the window. That clause is redundant: the coffee id hashes the publish date, so a stored row cannot get a newer date.
- **Not changed on purpose**: the 30-day filter in `fetchAllFeeds` stays. It defines what is captured. Removing it would upsert every product in every feed on each run, which risks the 60-second cron limit, and those rows would not be shown anyway.
- **Tests**: new `retention.test.ts` runs the real statements against a SQLite file by mocking `@libsql/client/web` with the Node client. It fails on the previous `db.ts` (2 of 3) and passes now. `npm test` 296/296, `npx tsc --noEmit` clean.
- **Gotcha**: duplicates that differ in `link` (for example rows written before the `resolveLink` change) no longer age out. They stay in the table, but the display window hides them after 30 days.
- **Gotcha**: the `LIKE '20__-%'` guard in `RECENT_COFFEES_SQL` matters now that non-ISO rows are kept. Compared as text, "Mon, 01 Dec 2025" sorts above every ISO date and would always show.

### 2026-12-07 — Record why each feed fails and for how many runs
- **Changed**: `feedFetcher.ts` `fetchOne` returns a `failReason`: `http_<status>`, `timeout` (the abort timer fired), `network` (any other throw) or `zero_entries` (2xx body with no entries). `clearTimeout` moved to `finally`, so a thrown fetch no longer leaves its timer running. `db.ts` adds `fail_reason` and `fail_count` to `feed_results` through the existing column migration, and `saveFeedResults` runs exported `SAVE_FEED_RESULT_SQL`, an upsert that adds 1 to `fail_count` on error and resets it on success. New `getFeedFailures()`, `sourceStore.getSourceFailures()`, and `failures` in the `GET /api/admin/sources` payload. The owner list shows, for example, "HTTP 404, 3 runs in a row" under a failed feed (`feedFilters.describeFailure`).
- **Why**: the cron stored only "ok" or "error", so a slow day and a dead domain looked the same, and the repair step had to guess.
- **Fixed on the way, pre-existing**: `saveFeedResults` used `INSERT OR REPLACE` and wrote `NULL` validators for every 304 reply, so conditional fetches worked only every other run. The upsert keeps the stored ETag and Last-Modified when a reply sends none. `migrateSchema` swallowed every `ALTER TABLE` error; it now ignores only "duplicate column".
- **Tests**: 4 `fetchAllFeeds` reason cases (404, empty feed, throw, timeout with fake timers); new `feedResults.test.ts` runs the migration twice and checks the streak, the reset and the kept ETag on a SQLite file; new `feedFilters.test.ts`. `npm test` 307/307, `npx tsc --noEmit` clean.
- **Gotcha**: rows that were already "error" before this change get `fail_count` 0 from the column default. The owner list says "Failed before reasons were recorded" for them until the next run counts 1.
- **Without Turso**: failures are not tracked; `getSourceFailures()` returns `{}`.

### 2026-12-07 — Bounded feed repair runner and daily automatic repair
- **Changed**: new `src/lib/feedRepair.ts`. `runRepair()` picks enabled failed feeds (`selectCandidates`), checks whether each works again, otherwise runs `triageFailedFeed` and validates the found feed, then saves a card or applies a change (`decideRepair`). It stops starting work when `shouldStop()` is true; the routes pass a 35-second deadline. `POST /api/admin/sources` `rescan_failed` uses it with suggestions only, and a new `undo_auto_replace` action calls `undoAutoReplace()`. New `GET /api/cron/triage` (daily at 08:00 UTC in `vercel.json`) uses it with `autoApply`: replace after 3 failed runs in a row, turn off a dead site after 7. Owner page: new cards for replaced (Keep, Undo), turned off, and restored feeds; the Rescan message now says how many feeds were checked and asks for another click if the deadline cut the run short.
- **Triage changes**: `feedTriage.ts` also tries `?format=rss` (Squarespace) and `.rss`, never offers the feed's own URL as the fix, and returns `incomplete` when stopped. `triageFailedFeeds` and the dead `feedSuggestion.ts` are deleted.
- **Why**: the old rescan triaged every failed feed in one request with no time limit, so with many failures it could pass the 60-second function limit and save nothing. Nothing ran on a schedule.
- **Fixed on the way, pre-existing**: every Dismiss button only hid the card in the browser; the server's `dismiss_suggestion` was never called, so cards came back on reload. `useOwnerActions.dismissSuggestion` now calls it, `doAction` takes the server's suggestion list from every reply, and a network error no longer leaves the buttons disabled.
- **Design notes**: a feed that works again is written as `ok` to `feed_results`; otherwise it stays "error" until the next refresh and every rescan would check it first. Cards with reason `auto_replaced`, `owner_kept` or `auto_disabled` keep the runner away from that feed until the owner dismisses the card, so the cron never acts twice on a feed the owner has not seen. Never-checked feeds go first, then the least recently checked, so repeated bounded runs cover the whole list. `/api/cron/triage` returns 503 without `CRON_SECRET`, because it changes the feed list.
- **Tests**: new `feedRepair.test.ts` (every `decideRepair` branch, candidate filtering and order, run outcomes, stop, error propagation, Undo), `cronTriageRoute.test.ts` (503, 401, run, 500), `describeRepairRun` cases, and 3 triage cases. `npm test` 336/336, `npx tsc --noEmit` clean, `npm run build` clean.
- **Gotcha**: on the Hobby plan each cron runs once a day at any minute inside its hour, so triage is scheduled 2 hours after the refresh rather than 1.

### 2026-12-07 — End-to-end tests against the production build
- **Changed**: new `e2e/` folder and `vitest.e2e.config.ts`; new script `npm run test:e2e` (build, then run). `e2e/setup.ts` starts `e2e/hrana-server.mjs` (a libSQL HTTP server on a temporary SQLite file, about 150 lines on `node:sqlite`), three mock roaster sites (`e2e/mockSites.ts`) and `next start`, then replaces the seeded roasters with the mock ones. `e2e/app.e2e.ts` has 19 ordered steps: owner Basic Auth guard (including the anonymous `add_user` that worked before the middleware move), visitor login and the `?redirect=` check, cron bearer checks, a 45-day-old coffee that stays stored but is never shown or found by search, failure reasons on the owner page, Run Cron, Rescan, Dismiss surviving a reload, and the daily repair: replace after 3 failures, Undo, re-enable, turn off a dead site after 7.
- **Why**: owner asked for end-to-end testing. The unit tests mock the database and the network; these run the real build, real SQL and real HTTP.
- **Result**: 19/19 in about 5 seconds after the build.
- **Gotcha**: `@libsql/client/web` rejects `file:` URLs and no libSQL server binary is available, hence the small server. It must answer 404 on `GET /v3-protobuf` so the client falls back to JSON `v2/pipeline`, and it must support `store_sql`, because the client sends batch statements by `sql_id`.
- **Gotcha**: local `next start` builds middleware redirects on `localhost`, not the address it listens on, so the login test compares paths only. On Vercel the host is correct.
- **Gotcha**: the Rescan button shows only under the Failed filter.
- **No new dependency**: Playwright and Chromium come with this environment and are loaded with `createRequire` at run time.

### 2026-12-07 — Fixes from the adversarial review of this branch
- **Security**: `safeRedirectPath` rejects a path that resolves to `//host` (for example `/.//evil.example`). The middleware refuses owner writes (not GET or HEAD) from another site with 403: `Sec-Fetch-Site` must be `same-origin`, or, without it, `Origin` must match `Host`. Browsers re-send Basic Auth credentials on cross-site requests, so credentials alone did not stop a forged POST.
- **Timeouts**: `feedValidator` reads the body inside its timer and returns `fetch_failed` for a broken or stalled body. `feedTriage.safeFetch` uses `AbortSignal.timeout`, so the body read is bounded too.
- **Display window**: the 30-day cutoff compares ISO text with an ISO cutoff (`strftime('%Y-%m-%dT%H:%M:%fZ', ...)`). The old `datetime()` cutoff used a space, so rows from the cutoff day showed for one extra day.
- **Init**: one memo, `ensureDbInit`, for every caller; a failed init is retried on the next call. `migrateSchema` rethrows any error except "duplicate column" (now tested).
- **Repair runner**: each feed has a 20-second budget, so one slow site cannot hold the queue. A replacement URL is used once per run and never when it is already a source. Writes go card first, so a failure partway leaves the feed under the hands-off card. A dead site is turned off only when the previous check also found it dead. The run reports `notYetChecked`. Rescan without Turso has no deadline (no 60-second limit locally) and returns JSON 500 on error.
- **Owner page**: `useOwnerCron` split into `useOwnerCron` (Run Cron) and `useOwnerRescan`; Rescan reloads the list after every run, failed or not, and the Rescan reply no longer carries suggestions. The message says "N not checked yet. Click again to continue." The turned-off card states the real rule.
- **E2E**: `setup.ts` stops started servers when startup fails. New cases: `/.//evil.example/steal`, two cross-site owner writes (403, no user added), Run Cron on a 504 HTML reply, and owner actions and Rescan with the request aborted. 24/24.
- **Tests**: new `dbInit.test.ts`, `adminSourcesRoute.test.ts`; more cases in `feedRepair`, `middleware`, `safeRedirect`, `feedValidator`, `retention`, `feedFilters`. `npm test` 369/369, `npx tsc --noEmit` clean, `npm run build` clean.
- **Gotcha**: Playwright's library has no auto-waiting `expect`; the E2E steps use `expect.poll` to wait for a button to be enabled again.

### 2026-12-07 — Second review round on the review fixes
- **Changed**: a feed that runs out of its own 20 seconds keeps its earlier `recommend_add` find if that feed still validates (`settleTriage`, `prevFeedUrl` on each candidate); before, the card became "manual review" and lost the Approve button. `auto_disabled` writes its hands-off card before it turns the feed off. Undo refuses equal `currentUrl` and `originalUrl` (400); before, it restored the feed and then deleted it. `siteAuthStore` uses `ensureDbInit`, so a visitor login no longer repeats the schema setup (about 6 database round trips) on every request.
- **Docs**: README states the real Rescan limits (no new feed after 35 s, no new probe after 20 s, about 50 s per request, no deadline and no cards without Turso). The owner page says "up to about a minute". TEST_PLAN no longer describes the removed `sourceStore` memo and lists the route tests.
- **Tests**: 5 new unit cases (earlier find kept or dropped, offered feed only from a `recommend_add` card, disable order, disable skipped when the card write fails, equal Undo URLs). New E2E step: the server runs Rescan but the browser gets a 500; the new card must still appear. Checked by moving the reload into the success branch: that step then fails. `npm test` 374/374, E2E 25/25, build clean.
- **Not changed**: `feedDiscovery.fetchText` (Quick Add from a store URL) has no fetch timeout. It predates this branch and is outside the repair path.

### 2026-12-07 — Third review round: turned-off card text
- **Changed**: `AutoDisabledCard` takes `enabled`. A feed that is on under an `auto_disabled` card shows "Site looks dead: automatic repair is off for this feed" and "The feed is on." Before, it always said "Turned off automatically".
- **Why**: the card is written before the disable, so a failed disable write leaves an enabled feed under the card. The owner can also turn the feed back on. In both cases the old title was false.
- **Tests**: new E2E step sets the dead feed back on in the database and expects the new title. E2E 26/26, `npm test` 374/374, build clean.
- **Docs**: README no longer says `sourceStore` memoizes `initDb`.
- **Not changed, pre-existing**: when Turso is down, `validateSiteUser` throws before it checks the owner credentials, `/api/auth/login` has no try/catch, and the login page leaves the button on "Signing in..." because `res.json()` on a non-JSON reply throws outside a catch. README says "The owner credentials always work as a fallback login", which is not true in that case.

### 2026-12-07 — Sign-in when the database is down; Quick Add time limit
- **Changed**: `validateSiteUser` checks the owner credentials first, without the database, so the owner can sign in when Turso is down. `/api/auth/login` returns a JSON 503 ("Sign-in is not available right now...") when the user store throws; before, it threw and Next sent an HTML 500. The login page wraps the request in `signIn()`, which never throws, so a non-JSON reply shows "Sign-in failed: the server did not answer..." and re-enables the button; before, it stayed on "Signing in...".
- **Changed**: `feedDiscovery` (Quick Add by store URL) uses `feedValidator.fetchBody`, so every fetch, body included, ends within 5 seconds. Each step's candidates (linked feeds, then the 11 common paths) are fetched at once and the first valid one in list order wins, so a request takes about 15 seconds at worst; before, up to 12 or more fetches ran one after another with no timeout. At most 10 feed links from the home page are tried.
- **Behaviour change**: a site user whose username equals `OWNER_USERNAME` can no longer block the owner password; the owner password always signs in.
- **Tests**: new `feedDiscovery.test.ts` (4) and `loginRoute.test.ts` (4). E2E: login page with a 502 HTML reply, and Quick Add of a mock store at the end of the suite. `npm test` 382/382, E2E 28/28, build clean.
- **Docs**: MANIFEST listed `isValidFeedUrl()` for `feedValidator` (the export is `validateFeedUrl()`) and called the login page a server component; both corrected.
- **Gotcha**: the owner page has two "Roaster name" boxes (Quick Add and Manual Add), so the E2E step scopes its locators to the Quick Add form.

### 2026-12-07 — Review of the sign-in and Quick Add fixes
- **Changed**: `feedDiscovery` scans only the first 100,000 characters of the home page for feed links (`MAX_HTML_SCAN_CHARS`). The link regex is quadratic on hostile input: a 1 MB page of `<link ` with no `>` took about 65 s of CPU, past the 60-second limit, even though the download ended in time.
- **Changed**: the E2E Quick Add step uses a new name. The old check read back a row the test setup had already created, so it passed even if Quick Add saved nothing.
- **Tests**: new unit case with a 1.2 MB hostile page (finishes in under 3 s). `npm test` 383/383, E2E 28/28, build clean.
- **Not changed, pre-existing**: the app has no `error.tsx`. During a database outage the owner can now sign in, but pages that read the database (the home page reads the tip link settings) show the generic Next.js error page.

### 2026-12-07 — Dead only on strong evidence; cards say what the check found
- **Changed**: `feedTriage.checkSite` (was `checkSiteAlive` and `classifyAfterRedirect`) returns `alive`, `dead` or `blocked`. Dead now needs strong evidence: DNS `ENOTFOUND`, `ECONNREFUSED`, or HTTP 404 or 410 on the home page. A timeout, any other fetch error (TLS, reset), any other non-2xx status (401, 403, 429, 451, 5xx) and a redirect to another domain are `blocked`: triage returns `manual_review` at once and probes nothing. Before, any 5xx, any non-2xx other than 401/403, any thrown fetch (5-second timeout included) and any offsite redirect counted as dead.
- **Stored reason**: `TriageResult.siteCheck` (for example `timeout`, `http_503`, `ok`) goes through `RepairOutcome.siteCheck` to a new `feed_suggestions.site_check` column. `feedFilters.describeSiteCheck` turns it into plain words on the deletion, turned-off and manual review cards, for example "The site did not answer within 5 seconds. It may be slow, or it may block automated checks."
- **Migration**: `migrateSchema` adds the column (the column list now names its table) and runs `DELETE_UNPROVEN_DEAD_CARDS_SQL`, which deletes `site_dead` cards with no `site_check`. Those were written under the old rule, and the next dead check would have counted them toward the automatic turn-off. Their feeds go back to the front of the repair queue.
- **Why**: the owner saw "site appears dead" for roasters whose sites load in a browser. The daily repair turns a feed off after 7 failed runs and two dead checks in a row, so a false dead check can turn off a live roaster.
- **Not reproduced**: the owner did not name the roasters, the container's network policy refuses roaster hosts (proxy 403), and Vercel Hobby keeps runtime logs for 1 hour (none found). The fix covers every way the old rule could call a live site dead, and the card now shows which one fired.
- **Tests**: `feedTriage` step-1 cases for each branch (ENOTFOUND, ECONNREFUSED, 404, 410 dead; timeout, reset, certificate error, 401, 403, 429, 430, 451, 500, 503, offsite redirect, 404 after an offsite redirect not dead). New `feedSuggestions.test.ts` (old dead cards removed, other cards kept, reason stored). `describeSiteCheck` cases. E2E: the dead mock site now refuses connections; a new mock answers 503 with a challenge page on every path and must get a manual review card, never a dead card or a turn-off after 7 failed runs. `npm test` 400/400, E2E 28/28, build clean.
- **Gotcha**: Node's fetch throws `TypeError("fetch failed")` with the system code on `err.cause.code`; a timeout from `AbortSignal.timeout` is a `DOMException` named `TimeoutError`. Ports 1 and 9 fail with "bad port", not `ECONNREFUSED`, so tests of a refused connection need a high port.

### 2026-12-07 — Links on repair cards
- **Changed**: `SuggestionCards.tsx` has a `UrlLink` that opens in a new tab with `rel="noopener noreferrer"`. The Recommend add card links the new feed and the site; the replaced, turned-off, deletion and manual review cards link the site. Cards get `website` (the source's website) from `FeedSuggestionCard`. New `src/lib/httpUrl.ts` `toHttpUrl()`: only http and https addresses become links, because the suggested feed comes from crawled HTML; any other address shows as plain text.
- **Why**: the owner wants to check a suggested feed and the site before "Approve & replace" or "Delete source".
- **Open question for the owner**: a feed link shows raw XML in a browser. A "Preview" button that lists the newest coffees in the suggested feed (server side, existing parser) is proposed, not built.
- **Tests**: `httpUrl.test.ts` (9). E2E: the Recommend add card links the suggested feed (href, target, rel) and the deletion card links the site. `npm test` 409/409, E2E 28/28, build clean.

### 2026-12-07 — Friendly error page
- **Changed**: new `src/app/error.tsx`, a client component that says "This page could not load. Try again in a few minutes." Its "Try again" button calls `router.refresh()` and then `reset()` in one transition, because the failed render came from the server and `reset()` alone re-renders the same failed payload. It logs the error to the browser console.
- **Why**: during a database outage the owner can sign in, but the home page reads the tip link settings from the database, so visitors and the owner saw the generic Next.js error page.
- **Not added**: `global-error.tsx`. It only catches errors in the root layout, which reads no data.
- **Tests**: `e2e/hrana-server.mjs` has a switch (`POST /outage/on`, `/outage/off`) that makes every query answer 503. The last E2E step signs in, turns the switch on, expects the new page, turns it off, clicks "Try again" and expects the coffee list. E2E 29/29, `npm test` 409/409, build clean.

### 2026-12-07 — Review fixes on the dead-site rule
- **Source**: an adversarial review workflow (4 reviewers, 4 verifiers) on the three commits above. Of 15 findings, 13 were confirmed (some reported the same defect) and are fixed here; 2 were rejected.
- **Changed**: `checkSite` follows redirects, so a home page that redirects to another domain whose host fails DNS or refuses the connection was still called dead (the fetch throws before the offsite check). A dead fetch failure now triggers `confirmDead`: one more GET of the home page with `redirect: "manual"`. Only a failure of the roaster's own host stays dead; a 3xx gives `redirect_target_failed`, any other answer gives `network_error`. This adds one fetch, only on the dead path. The 2026-12-07 entry above said the fix covered every way the old rule could call a live site dead; that was not true until this change.
- **Changed**: a home page that answers 401 or 403 counts as alive again, so its feeds are probed, as before this branch. The previous commit sent these straight to manual review, which lost feed discovery behind a gated home page. The card keeps `http_401` or `http_403` as its reason.
- **Changed**: `upsertFeedSuggestion` and `listFeedSuggestions` call `ensureDbInit` first. Without it, Dismiss or Undo as the first request after a deploy failed on the missing `site_check` column until another request ran the migration.
- **Changed**: manual review cards with no stored reason say "The reason was not recorded." The old code also wrote them for 401/403 home pages, so "The home page loads" was false. New card texts for `http_401` and `redirect_target_failed`. `DELETE_UNPROVEN_DEAD_CARDS_SQL` is no longer exported (no consumer).
- **E2E**: the dead mock site is fixed at `127.0.0.4:2`. Port 2 is below the range the system gives for port 0 and is not on fetch's blocked-port list, so no test server can take it; the released-port helper is deleted. The Quick Add comment no longer says it runs last.
- **Tests**: offsite redirect with a failing target (301 with ENOTFOUND, 302 with ECONNREFUSED), a refused first fetch with a working second, 401/403 with a working feed (recommend_add) and without (manual_review, reason kept), `describeSiteCheck` table order and unknown reasons. `npm test` 415/415, E2E 29/29, build clean.
- **Rejected by the verifiers**: "no working feed was found" on a card from a feed that ran out of time (the time-out path writes a recommend_add card when an earlier find still validates, and the text is accurate otherwise); feeds turned off under the old rule never rechecked (no feed in production can have reached 7 recorded failures yet).

### 2026-12-07 — Preview on the Recommend add card
- **Changed**: new `src/lib/feedPreview.ts` `previewFeed()`: reads a feed with `feedValidator.fetchBody` (5-second limit, body included), parses it with `feedParser.parseFeed`, keeps coffees only (`isCoffeeEntry`, now shared with `validateFeedUrl`), and returns the newest 5 and the feed's coffee count. New owner action `preview_feed` in `/api/admin/sources`. New `useFeedPreview` hook and a Preview / Hide preview button on the Recommend add card; the reply is checked with `apiResponse.isFeedPreview`.
- **Why**: a feed link shows raw XML in a browser, which the owner cannot judge. The owner approved the mockup.
- **Guard**: `preview_feed` reads only a feed that a `recommend_add` card offers (404 otherwise), so the owner endpoint never fetches an address it is simply given. Triage already fetched that feed from the server, so the preview adds no new exposure.
- **Tests**: new `feedPreview.test.ts` (5), route cases (4 kinds), `isFeedPreview` cases. E2E: Preview on the moved site's card shows "Newest coffees in this feed (1 of 1):" and the coffee with its date and price, and Hide preview removes it. `npm test` 431/431, E2E 29/29, build clean.
- **Gotcha**: `formatDate("")` returns "Invalid Date" (`toLocaleDateString` does not throw), so the card leaves out a missing date before formatting.

### 2026-12-07 — Review fixes on Preview
- **Source**: an adversarial review workflow (2 reviewers, 2 verifiers) on the Preview commit. All 5 findings were confirmed and are fixed here.
- **Changed**: a feed address that answers 200 with a web page or an empty body (a closed store's password page, for example) showed "This feed has no coffees right now." `previewFeed` now answers "This address did not return a feed. It may have moved or closed." (502). The check is the new `feedValidator.looksLikeFeed`, which `validateFeedUrl` also uses for `not_feed`.
- **Changed**: the Recommend add card is keyed by its suggested feed, so a preview of an earlier feed is dropped when a repair run rewrites the card while the page is open.
- **Changed**: the preview line moved from the card to `formatters.formatPreviewLine`, with tests for a missing date and a missing price. The `previewFeed` doc comment no longer says the site would add every listed coffee: the refresh adds only coffees from the last 30 days, and the listed dates show which ones.
- **Tests**: a route case where the recommend_add card offers a different feed (404, no fetch). Removing `c.suggestedFeedUrl === url` from the guard now fails it; before, every test still passed. `npm test` 437/437, E2E 29/29, build clean.
- **Not tested**: the card key. The unit tests run in Node with no component setup, and an E2E check would need a repair run to rewrite a card while the page is open.

### 2026-12-08 — Microsoft Clarity tag
- **Changed**: `src/app/layout.tsx` has a second inline `<head>` script, after the theme script, with the standard Microsoft Clarity loader for project `zpiise5vuf`. It loads `https://www.clarity.ms/tag/zpiise5vuf` async on every page, including `/login` and the owner pages.
- **Affected**: every page. No CSP is set in `next.config.mjs` or `vercel.json`, so nothing blocks the script.
- **Tests**: no new branch, so no new test. On `next start`, `/login` has the tag in `<head>`, `window.clarity` is a function and no page error is thrown. `npm test` 437/437, E2E 29/29, build clean.

### 2026-12-08 — Hide coffees the store no longer sells
- **Problem**: ILSE Coffee coffees showed on the front page, but their pages say "This coffee is no longer available." ILSE tags retired coffees `archived` in Shopify, and Shopify still reports them `available: true`. On 2026-12-08 at about 18:45 UTC, ILSE republished its archive, so each archived coffee got a new `published` date and looked like a new release. ILSE's configured feed `collections/beans.atom` returns 404; `collections/all.atom` (the feed triage probes first) holds the archive. The right feed is `collections/all-products.atom` (current coffees only). The owner must change it on the owner page.
- **Changed**: `feedParser.parseAtomFeed` drops Shopify entries with a retired tag (`RETIRED_TAGS` in `heuristicsData.ts`: archived, archive, sold out, sold-out, soldout, discontinued; whole tag, case ignored), through `heuristics.hasRetiredTag`.
- **Changed**: new `src/lib/availability.ts`. At the end of `runRefresh` (cron and Run Cron, not the visitor-triggered refresh), `runAvailabilityChecks` checks in-window, non-merch coffees, never-checked first, then oldest check first, 10 at a time, until 40 s after the refresh started (`AVAILABILITY_BUDGET_MS`). Shopify links: `/products/<handle>.js`; `available: false` or a retired tag means not for sale. Otherwise, or when the JSON fails, the product page: 404 or 410 means not for sale, 2xx means for sale, anything else is unknown. New columns `unavailable_at` and `availability_checked_at`. Not for sale sets `unavailable_at` (first time kept); for sale clears it (restock); unknown changes nothing. `RECENT_COFFEES_SQL` hides rows with `unavailable_at`. Rows are never deleted. The cron reply and the Run Cron message add `checked` and `unavailable`.
- **Rejected approach**: hide coffees missing from the latest feed. Feeds are capped (Shopify .atom gives 25 entries), not all are newest first, and some are curated collections, so a missing entry does not mean a retired coffee. It also would not have helped ILSE: the archived coffees are in the feed.
- **Limits**: non-Shopify stores (Squarespace, WooCommerce, WordPress) are hidden only on a 404 or 410 page; a sold-out page that answers 200 stays shown. Merch is not checked. A check that starts just before the deadline can run 10 s more (JSON and page, 5 s each), so the cron can end near 50 s plus the save.
- **Found, not fixed** (fixed in "Merch rule matches whole words" below): `isMerchandise` matches keywords as substrings, so "Pink Bourbon" is merch ("pin") and is hidden by default; so is any title that contains "filter", "class", "cap" or "hat", also inside another word ("Filter Roast", "Classic", "Capucas"). These coffees are also not checked. The E2E cron count (`checked: 3`) records this.
- **Tests**: new `availability.test.ts` (URL mapping, JSON judgement including ILSE's archived-but-available product, page status table, JSON-then-page fallback, deadline) and `availabilityStore.test.ts` (real SQL on SQLite: order, hide and keep, first time kept, unknown, restock, upsert does not undo). Parser and heuristics cases for retired tags; refresh order and deadline. Removing any of 8 new rules fails a test. E2E: the mock shops answer `/products/<slug>.js` and pages; a removed product (404) and a sold-out product are hidden after the first cron with their rows kept; an `archived` feed entry is never stored. `npm test` 480/480, E2E 32/32, build clean.
- **Clarity**: the tag on the live site loads, `clarity.js` runs and sends to `q.clarity.ms/collect` (checked with Playwright on `/login`). The site side works, so the missing data is on the viewer side (a blocker) or in the Clarity project settings (IP blocking, filters).

### 2026-12-08 — Review fixes on the availability check
- **Source**: an adversarial review workflow (3 reviewers, 6 verifiers) on the commit above. 3 findings were confirmed, all the same defect; 3 were rejected.
- **Changed**: a failed Shopify JSON request (timeout, network error, 429, 5xx) fell back to the product page. A sold-out or archived Shopify page answers 200, so one failed request showed a hidden coffee again. Now only a JSON 404, or a 200 that is not Shopify product JSON, falls back to the page; any other failure is "unknown" and changes nothing. Gotcha: a store that is not Shopify but answers 403 on `/products/<handle>.js` is never checked.
- **Changed**: the checks follow rule (b) of the 2026-05-12 revert ("per-host rate-limited"), which the first commit missed. `groupByHost` groups coffees by store; each worker takes one store and checks its coffees one request at a time (`AVAILABILITY_CONCURRENCY` is now stores at once). A store's first check with no answer ends its checks for that run, and its unchecked coffees keep their place in line.
- **Tests**: JSON 503, 429 and unreachable with a 200 page give "unknown" without a page request; JSON of another shape falls back to the page; host grouping; at most one request in flight per store; a store stops after a 429 while another store goes on; the deadline stops a store mid-list. The refresh deadline test uses a clock that moves, so a deadline taken after the feeds fails it. Removing any of the new rules fails a test.
- **Rejected by the verifiers**: a feed whose entries all carry a retired tag now counts as having no entries (intended: nothing in it may be shown; for ILSE it stops triage from choosing `all.atom`, the archive); one 404 hides a coffee at once (a 404 product link is dead for the visitor too, and the next "available" check shows it again); the deadline test's constant clock (a test gap, fixed above).

### 2026-12-08 — Second review of the availability check
- **Source**: a review workflow (2 reviewers, 5 verifiers) on the commit above. 2 findings were confirmed (both low); the rest were rejected.
- **Changed**: grouping by store broke the "never checked first" order. A worker checked a whole store, including coffees checked the day before, before it took the next store, so a new coffee in an 11th store could miss the run. `groupByHost` and `checkStore` are deleted. Now each free worker takes the first coffee in `COFFEES_TO_CHECK_SQL` order whose store is not blocked. A store is blocked while its check runs (one request at a time per store) and for the rest of the run after a check with no answer. A worker with nothing to take stops; the store it waited for still has a worker, so no coffee is left before the deadline.
- **Tests**: the "goes on with other stores" test also passed if one store's failure stopped every store, because the other store's only check had already started. It now gives that store a second coffee that starts after the 429. New test: with 11 stores, every store's new coffee is checked before any store's older coffee; the previous commit's code fails it. Removing the per-store block, the stop after a failure or the deadline each fails a test, and a global stop fails one too.

### 2026-12-08 — Merch rule matches whole words
- **Problem**: `isMerchandise` matched keywords as substrings over the title, product type and tags. "Pink Bourbon" was merch ("pin"), and so were "Classic", "Capucas", "Kiamugumo" and "Bookkisa". Noisy tags ("Gift Guide: Coffee", "brewing", "meta-related-collection-accessories") and coffee names ("Filter Roast", "5lb Bag", "Cup of Excellence", "Drip Bag") also made coffees merch. Merch is hidden by default and is not checked for sale.
- **Method**: 8,316 feed entries (6,294 unique products) from 262 stores in the sources list, read on 2026-12-08. 1,803 products from 231 stores were labeled coffee, bundle or other. The old rule flags 2,322 products; 570 of them have a product type that names coffee (`COFFEE_TYPE_WORDS`). On the labels the old rule hid 329 coffees and showed 256 non-coffee products. The new rule hides 23 coffees and shows 237 non-coffee products. The TypeScript rule gives the same answer as the scored rule on all 6,294 products.
- **Changed**: `heuristics.isMerchandise` matches whole words, ignoring case, with a plural "s" or "es". In order: a merch category word (`MERCH_PRODUCT_TYPES`) in the title or product type; a merch item word in the product type (`MERCH_TYPE_ITEMS`); if the product type names coffee (`COFFEE_TYPE_WORDS`), only `MERCH_KEYWORDS` in the title; a category word in a tag (`MERCH_TAG_WORDS`, without gift, brewing and accessories); then `MERCH_KEYWORDS` or `COFFEE_NAME_MERCH_KEYWORDS` (bag, pouch, cup, class, brewer, filter) in the title. Keywords that a shorter word in the lists already matches as a whole word ("t-shirt", "tote bag", "gift card") are deleted. New keywords: tee, cupping, filter paper.
- **Changed**: `feedValidator.isCoffeeEntry` is deleted. It also ran `isMerchandise` on the title alone, which would undo the coffee product type. `validateFeedUrl` and `previewFeed` now use the parser's `isMerch`.
- **Rejected**: reading the coffee kind from tags when the product type is empty. It saved 6 more coffees of 1,803 for one more branch.
- **Limits**: a product with no type and a coffee-name word in its title is still merch ("Kona Espresso (5# Bag)", "Drip Bags (6 Pack)", "Cold Brew Pouch"). "mug" is not a merch item word in the product type, because one roaster types its coffees "Special Mug".
- **Limits**: rows stored under the old rule keep their `is_merch` until a refresh stores them again (the upsert sets `is_merch`). A coffee wrongly marked merch that has left its store's feed stays hidden until it leaves the 30-day window. A one-time fix is not possible: product type and tags are not stored, and the title alone would show real merch.
- **Tests**: whole words (including a word that ends in a keyword, "Blueprint"), plurals, coffee-name words on a coffee type, an item word in the type, tags that count and tags that do not, "Special Mug". Removing any part of the rule's code fails a test; single words in the lists are not each tested. E2E cron count is back to `checked: 4`. `npm test` 507/507, E2E 32/32, build clean.

### 2026-12-08 — Review fixes on the merch rule
- **Source**: an adversarial review workflow (2 reviewers, 20 verifiers) on the commit above. 7 findings were confirmed, all low; 3 were rejected.
- **Changed**: the plural "es" is allowed only after s, x, z, ch or sh, so "pin" no longer matches "Twin Pines" ("cap" and "Capes", "hat" and "Hates" likewise). A space in a list entry also matches a hyphen, so a "Single-Origin" product type names coffee. A combining accent counts as part of a word, so "pin" does not match "Piña" written with a separate tilde (NFD). The rule still gives the same answer on all 6,294 products.
- **Changed**: MANIFEST no longer lists the deleted `isCoffeeEntry`. The README line says what a coffee product type changes. The merch entry above had wrong counts: 262 stores (not 229), 570 coffee-typed products flagged (not 512), and "filter paper" was also a new keyword. The earlier commit message says 229 stores; 231 is right for the labels.
- **Tests**: "Twin Pines Blend", NFD "Piña", a "Single-Origin" type and "Hario Filter Paper" on a coffee type. Removing each fix fails its test. `npm test` 510/510, E2E 32/32, build clean.
- **Rejected by the verifiers**: the README line misstates the order of checks (it lists them in order); no test covers the deleted title-only check in validation and preview (the parser's `isMerch` is the one source, and its rule is tested); the old test "detects merch by tag" passes through its "equipment" type (a new test covers tags).

### 2026-12-09 — A removed listing takes its coffees off the site; Edit a listing
- **Problem**: the owner removed the old ILSE listing, but its archived coffees still showed after Run Cron. A coffee row has no link to its listing except the roaster name, and nothing read that link, so Remove changed nothing on the site. The availability check hides these coffees (on 2026-12-09 ILSE's `/products/<handle>.js` still answers `available: true` with the tag `archived`), but it checked never-checked coffees in insert order. ILSE's archive, republished on 2026-12-08 at about 13:44 to 14:05 UTC, was stored last, so it waited behind every older unchecked coffee.
- **Changed**: `RECENT_COFFEES_SQL` and `COFFEES_TO_CHECK_SQL` keep only coffees whose roaster is the name of a listing that is on (`LISTED_SQL`, trimmed and lowercased like `roasterSummary.joinKey`). Remove, turn off and the repair's automatic turn-off take a listing's coffees off the site at once, and their product pages are not checked. Rows are kept.
- **Changed**: never-checked coffees are checked newest release first, so the top of the home page, and an archive a store republishes, are checked first.
- **Changed**: an Edit button on each listing opens `EditSourceForm` (name, feed URL, website). New `edit` action, `sourceStore.editMasterSource`, `db.updateFeedSource`; on/off is kept. 404 when the listing is gone, 409 when another listing has the new feed URL. A changed feed URL deletes the card about the old feed. `doAction` now resolves true when the server accepted, and the form stays open when it did not; every `doAction` prop type is `Promise<boolean>`.
- **Rejected**: a `source_url` column on coffees. Rows stored before it would have no URL, so it could not tell ILSE's archive rows from good rows when the listing is added back under the same name. The name link already exists and the roasters page uses it.
- **Limits**: a listing added back under the same name shows its old rows again; ILSE's archive rows then wait for the availability check, which now reaches them first. The name match ignores only outer spaces and ASCII letter case (SQLite `trim()` and `lower()`), less than `roasterSummary.joinKey`. Any other rename, including a case change of an accented letter, hides the listing's coffees until the next refresh stores them under the new name; a coffee no longer in the feed stays hidden. Remove or turn off does not hide coffees while another listing that is on has the same name (Blueprint Coffee and Oddly Correct each have two feeds). Not added: a check that an edited feed URL works; the dot turns red after the next run if it does not. MANIFEST said 9 action handlers before this change; there were 10, now 11.
- **Tests**: new `listedCoffees.test.ts` (real SQLite: name match ignoring case and outer spaces, newest-first check order with rows stored oldest first, Remove hides and keeps rows and skips checks, turn off and on, edit keeps on/off and coffees). Route `edit` cases (in place, card kept when the URL is the same, website default, 404, 409, 400s); store edit with and without Turso. `retention.test.ts` now lists its roaster. E2E: Edit changes Blocked Roaster's feed URL and drops its manual review card; a 409 keeps the form open (fails if the form always closes); Remove hides Moved Roaster's coffee, keeps the row, and adding it back shows it. `npm test` 526/526, E2E 35/35, build clean. Not tested at this point: the listing-side `trim()` and the Edit form's empty-website fallback (see the next entry).

### 2026-12-09 — Review fixes on the listing rule and Edit
- **Source**: an adversarial review workflow (4 reviewers, 3 verifiers per finding) on the entry above. 19 findings; 16 were confirmed by at least 2 of 3 verifiers (several report the same defect) and are fixed here; 3 were rejected.
- **Changed**: `upsertFeedSource` and `updateFeedSource` also clear the feed's ETag and Last-Modified in `feed_results` (`FORGET_FEED_VALIDATORS_SQL`, same batch). Before, a rename at the same feed URL (Edit, Add or Quick Add at an existing URL, or Remove and Add under a new name) left the validators, the store answered 304, nothing was stored under the new name, and the listing showed no coffees until the store changed its feed. A verifier saw WordPress and Squarespace feeds answer 304 to their own validators; ILSE's Shopify feed answers 200. Cost: one full download after each listing write.
- **Changed**: `DEDUPE_COFFEES_SQL` groups by `lower(trim(roaster))` again (until the 2026-09-11 entry it grouped by `roaster`). With two listings carrying the same product (the old and new ILSE listings), the cleanup could keep the other listing's copy, and removing that listing then hid the coffee. Rename leftovers now stay stored under the old name, and `LISTED_SQL` keeps them off the site, which was the reason the roaster was dropped from the group.
- **Changed**: Edit deletes a card left at the new URL by a removed listing, and Remove deletes the removed listing's card. Moving a feed that the daily repair replaced back to its original feed writes Undo's `owner_kept` card first, so the next repair run does not replace it again. If a repair run removes the listing between the check and the write, Edit answers 404 instead of 200.
- **Changed**: an empty website on Edit means the feed URL; the rule moved from the form to the route, where it is tested. The Edit form has visible labels (the fields are filled in, so placeholders never show). A list reload no longer shows the loading skeleton, so an open Edit form and what the owner typed survive Run Cron, Rescan and card actions.
- **Changed**: comments, README and the entry above say the name match ignores only outer spaces and ASCII letter case, and that a listing with the same name as another listing that is on keeps its coffees shown. `availabilityStore.test.ts` adds its own listing under a name that is not in the seed list; it passed only because the seed has "ILSE Coffee".
- **Limits**: after a rename, a sold-out coffee still in the feed gets a new id with no availability state and shows until the check reaches it (never-checked coffees go first). An Edit that collides with a URL a repair run inserts in the same moment answers 500; the form stays open with "Action failed".
- **Rejected by the verifiers**: a refused edit shows its reason only at the top of the page (usability; the form stays open); editing only the feed URL keeps the old website when it had defaulted to the feed URL (the field shows it); a URL edit moves the row out of the Failed view (the new URL has no health yet, which is correct).
- **Tests**: `listedCoffees.test.ts` adds a listing name with outer spaces, two listings that carry one product (cleanup, then Remove one), and validators forgotten after an add, a rename and an edit. `db.test.ts`: a second copy under the same name in another case and spacing is dropped; copies under two names are kept. Route cases: empty website, orphan card at the new URL, Undo card written before the edit, 404 on the race, Remove deletes the card. E2E: the edited listing's old card is gone from `feed_suggestions`; an open Edit form keeps its typed value through Run Cron. Removing any of these rules, or the listing-side `trim()`, fails a test (each checked). `npm test` 535/535, E2E 36/36, build clean.

### 2026-12-09 — Clarity does not record automated browsers
- **Problem**: Clarity showed two live recordings at 22:11 PST on 2026-12-08, both HeadlessChrome, both stopped on `/login?redirect=/` with 1 second of activity. The PR #82 production deployment (`dpl_enYgEJCrbfQ4HhjS19rGfPRqZ8tA`) was created at 22:09:57 PST and was ready at 22:11:17 PST. The recordings are probably Vercel's screenshot of the new deployment. This is an inference from the times: no log ties them to Vercel, and an agent's Playwright check of the live site would look the same. A browser with no session cookie is sent to `/login`, so every such visit records as a visitor stuck at sign-in. The login page works (E2E "visitor login").
- **Changed**: the Clarity tag in `layout.tsx` returns before it loads when `navigator.webdriver` is true or the user agent contains `HeadlessChrome`. This also stops E2E runs and Playwright checks from sending sessions to the Clarity project.
- **Gotcha**: a Playwright check on the live site can no longer prove the tag works, because Playwright sets `navigator.webdriver`. Check with a normal browser, or with `navigator.webdriver` set to false and a normal user agent (as the E2E test does).
- **Not changed**: Clarity's own "Bot Detection" setting. Its FAQ says bots can still get through with it on.
- **Tests**: E2E: webdriver on with a browser user agent, and webdriver off with a HeadlessChrome user agent, do not load the tag; webdriver off with a browser user agent loads it. The test records each request to clarity.ms and aborts it; it expects no request, or exactly one to `https://www.clarity.ms/tag/zpiise5vuf`. Removing either check, the loader, or changing the project id fails a test. `npm test` 535/535, E2E 39/39, build clean.
- **Review**: an adversarial review workflow (3 reviewers, 4 verifiers) found no defect in the check. 3 low findings were confirmed and fixed here: the first test checked `typeof window.clarity`, which the snippet sets before any request, so a broken loader or a wrong project id still passed; the code comment said automated browsers have no session, which is false for signed-in E2E runs; this entry gave the creation time as proof of the source. 1 was rejected (the entry does not say whether Clarity's Bot Detection is on; the check does not depend on it).

# CoffeeRadar

CoffeeRadar is a Next.js app that aggregates recent coffee releases from specialty roasters by fetching and parsing RSS/Atom feeds, then displaying the results in a searchable, filterable UI.

## What it does

- Aggregates feed entries from a master source list of roasters.
- Parses and normalizes release data (coffee name, process, notes, price, image, link, date).
- Shows data in a responsive table with search, sorting, and filtering.
- Supports a protected owner admin area for managing feed sources and site users.
- Supports site-wide password protection with cookie-based sessions.
- Supports either:
  - **Turso (libSQL)** for persisted data, or
  - **in-memory fallback** for local/dev use when Turso is not configured.

---

## Tech stack

- **Framework:** Next.js 14 (App Router)
- **Language:** TypeScript
- **UI:** React + Tailwind CSS
- **Feed parsing:** `fast-xml-parser`
- **Database (optional):** Turso (`@libsql/client`)
- **Testing:** Vitest

---

## Architecture overview

### Data flow

1. Source list is loaded from the master source store (`sourceStore`) using:
   - DB-backed `feed_sources` table when Turso is configured, or
   - in-memory list seeded from `data/sources.json`.
2. `fetchAllFeeds()` fetches enabled feeds with bounded concurrency.
3. `parseFeed()` handles Atom and RSS formats and extracts normalized coffee entries. It drops Shopify entries with a retired tag such as `archived` or `sold out` (`RETIRED_TAGS`).
4. Entries released in the last 30 days (`RELEASE_WINDOW_DAYS`) are kept, sorted by date, and stored.
5. The cron refresh then checks product pages (`runAvailabilityChecks`) and marks coffees the store no longer sells.
6. Public UI fetches `/api/coffees` and renders the table.

### Storage modes

- **With Turso (`TURSO_DATABASE_URL` set):**
  - Stores coffees, feed health, feed results, source list, and site users in DB.
  - Supports cron refresh and persistent health/status.
- **Without Turso:**
  - Fetches feeds directly on demand.
  - Keeps short-lived response cache and in-memory source/health state.
  - Site users stored in `data/local-auth.json`.

---

## Site protection

### How it works

Site protection is **automatically enabled** when `OWNER_PASSWORD` is set. No separate toggle is needed. When enabled, all public pages and API routes require authentication — visitors are redirected to a login page.

The system uses **defense-in-depth** with three independent auth layers:
1. **Middleware** (`src/middleware.ts`) — intercepts all requests, asks for the owner credentials (Basic Auth) on `/owner/*` and `/api/admin/*`, redirects unauthenticated visitors to `/login`, returns 401 for API routes. An owner write (not GET or HEAD) sent from another site gets 403, even with valid credentials, because the browser re-sends Basic Auth credentials on cross-site requests. Wrapped in try/catch so exceptions deny access (fail-closed).
2. **Server component guard** (`page.tsx`) — checks auth server-side before rendering the home page. Uses `force-dynamic` to prevent static generation from bypassing auth.
3. **API route guards** (`/api/coffees`, `/api/sources`) — each route independently validates the session cookie before returning data.

Sessions use HMAC-SHA-256 signed cookies (7-day expiry, HttpOnly, SameSite=Lax).

### How to turn it on

Add these environment variables in your hosting dashboard (e.g., Vercel):

| Variable | Value | Required |
|----------|-------|----------|
| `OWNER_USERNAME` | Your chosen username | Yes |
| `OWNER_PASSWORD` | Your chosen password | Yes |
| `SESSION_SECRET` | Random string, 32+ characters | Yes (production) |

Then redeploy. The site will show a login page instead of the coffee data.

### How to turn it off

Either:
- Remove `OWNER_PASSWORD` from your environment variables, or
- Add `SITE_PROTECTION_ENABLED=false` to keep the password for admin panel access while making the public site open

### Owner vs. site users

There are two tiers of authentication:

| | Owner | Site Users |
|--|-------|-----------|
| Created in | Vercel env vars (`OWNER_USERNAME`/`OWNER_PASSWORD`) | Admin panel at `/owner/feeds` |
| Can log in at `/login` | Yes | Yes |
| Can access admin panel (`/owner/feeds`) | Yes (via Basic Auth) | No |
| Can add/remove users | Yes | No |
| Can be deleted | No (env var) | Yes (from admin panel) |

The owner credentials always work as a fallback login, even when the database is down, because they are checked before the database. Site users are stored in the database (Turso) or local file (`data/local-auth.json`).

### Managing users

1. Log in at `/login` with your owner credentials.
2. Go to `/owner/feeds` (you'll be prompted for Basic Auth — same credentials).
3. Use the **Site Access Control** section to add or remove users.
4. Each user gets their own username and password and can log in independently.

---

## Key routes

### Public (protected when `OWNER_PASSWORD` is set)

- `GET /` — Main CoffeeRadar page.
- `GET /roasters` — A–Z roaster index with per-roaster coffee panels.
- `GET /api/coffees` — Returns cached/persisted coffee entries + health metadata.
  - Query `?refresh=true` forces a feed refresh.
- `GET /api/sources` — Returns source list and current health map.

### Authentication

- `GET /login` — Login page.
- `POST /api/auth/login` — Authenticate with username/password, sets session cookie.
- `POST /api/auth/logout` — Clears session cookie.

### Owner/Admin (Basic Auth protected)

- `GET /owner/feeds` — Owner feed management UI and site user management.
- `GET /api/admin/sources` — Source list, health, failure reasons, and repair cards.
- `POST /api/admin/sources` — Source actions:
  - `add_from_store` (auto-discover feed URL from store URL)
  - `add`
  - `toggle`
  - `remove` (also deletes the listing's repair card)
  - `edit` (changes a listing's feed URL, name and website in place; on/off is kept, and an empty website means the feed URL. 404 when the listing is gone, 409 when another listing has the new feed URL. A changed feed URL deletes the repair cards at the old and new URL. Moving a feed that the daily repair replaced back to its original feed works as Undo: automatic repair stays off for it.)
  - `rescan_failed` (writes suggestion cards for failed feeds; it never changes the feed list. It starts no new feed after 35 seconds, and a feed starts no new probe after 20 seconds, so one request can take about 50 seconds. The message says how many feeds were not checked yet. Click again to continue. Without Turso, one request checks every failed feed and saves no cards.)
  - `approve_suggestion`, `dismiss_suggestion`, `delete_dead_source`
  - `undo_auto_replace` (restores a feed the daily repair replaced and turns automatic repair off for it)
  - `preview_feed` (the newest 5 coffees in a feed and the feed's coffee count; only a feed that a Recommend add card offers, else 404; 502 with the reason when the feed cannot be read)
- `GET /api/admin/sources/csv` — Export source list CSV.
- `GET/POST /api/admin/site-auth` — List/add/remove site users.
- `POST /api/admin/refresh` — Runs the same refresh as `/api/cron`. The owner page's Run cron button calls it, because the browser cannot send `CRON_SECRET`.

### Scheduled refresh

- `GET /api/cron` — Runs feed refresh, writes DB records, and cleans old data.
  - Intended to be called by Vercel cron.
  - Validates bearer token if `CRON_SECRET` is set.
- `GET /api/cron/triage` — Daily automatic feed repair at 08:00 UTC. Returns 503 if `CRON_SECRET` is not set.
  - A feed that failed 3 runs in a row gets a replacement feed if one passes validation. The owner page shows an Undo card.
  - A feed that failed 7 or more runs in a row is turned off if its site looked dead on two checks in a row. The owner page shows a card.
  - A site counts as dead only on strong evidence: its own domain does not exist, its own server refuses the connection, or its home page answers 404 or 410. A failure after a redirect, a timeout, a connection error, a redirect to another domain, or any other error status (for example 429 or 503 from bot protection) gives a "Manual review needed" card. A home page that answers 401 or 403 still gets its feeds probed. The deletion, turned-off and manual review cards say in plain words what the check found.
  - A feed with an automatic-repair card is left alone until the owner dismisses the card.

---

## Environment variables

Copy `.env.example` to `.env.local` for local development:

```bash
# Site protection (auto-enabled when OWNER_PASSWORD is set)
OWNER_USERNAME=          # Username for login and /owner admin panel
OWNER_PASSWORD=          # Password for login and /owner admin panel
SESSION_SECRET=          # Random string, min 32 chars (required in production)

# Optional
SITE_PROTECTION_ENABLED= # Set to "false" to explicitly disable site protection
CRON_SECRET=             # Bearer auth for /api/cron; required for /api/cron/triage
NEXT_PUBLIC_TIP_URL=     # https URL for the tip link (owner card can override)
NEXT_PUBLIC_SUGGEST_EMAIL= # Address behind "Suggest a roaster" on /roasters

# Database (optional — app works without Turso in local/dev mode)
TURSO_DATABASE_URL=
TURSO_AUTH_TOKEN=
```

### Behavior notes

- If `OWNER_PASSWORD` is set, site protection is automatically enabled.
- If `OWNER_USERNAME` / `OWNER_PASSWORD` are missing, owner/admin routes return `503`.
- If `SESSION_SECRET` is missing in production, the app throws an error (fail-closed).
- If Turso is not configured, app still works in local mode with in-memory fallback.
- `NEXT_PUBLIC_TIP_URL` is the starting tip URL. It shows a link in the home header and a
  line in the footer. The value must use https, or nothing renders. Leave it unset to show
  no tip link at all.
- The Tip Link card in `/owner/feeds` overrides that env value and switches the link off or
  on without a redeploy. The setting is stored in the `site_settings` table; without Turso
  it is held in memory and resets when the server restarts.
- `NEXT_PUBLIC_SUGGEST_EMAIL` adds a "Suggest a roaster" link to `/roasters`. Leave it
  unset to hide the link. The address appears in the page source, so expect scrapers.

---

## Local development

```bash
npm install
npm run dev
```

Then open `http://localhost:3000`.

---

## Testing

```bash
npm test          # Run all tests (single run)
npm run test:watch  # Watch mode
npm run test:e2e  # Build, then run the end-to-end tests
```

The project uses **Vitest**. See [TEST_PLAN.md](TEST_PLAN.md) for the full test plan, coverage matrix, and manual e2e smoke checklist.

Current suites in `src/lib/__tests__/`:

- `session.test.ts` — Cookie creation, validation, tampering detection, expiry
- `crypto.test.ts` — Password hashing, verification, salt randomness
- `authGuard.test.ts` — Auth guard for server components and API routes, fail-closed behavior
- `feedParser.test.ts` — Atom/RSS feed parsing and normalization
- `feedParserHelpers.test.ts` — Pure helpers for image/price/text extraction and link resolution
- `apiResponse.test.ts` — `/api/coffees` response validation at the client boundary
- `feedFetcher.test.ts` — Concurrent feed fetch orchestration
- `coffeeFilters.test.ts` — Client-side filtering logic
- `formatters.test.ts` — Date and text formatting utilities, including the Preview line
- `noteColors.test.ts` — Tasting note color mapping
- `heuristics.test.ts` — Coffee type, process and merchandise heuristics
- `heuristicsHelpers.test.ts` — Tokenization, noise filtering, and case normalization
- `db.test.ts` — `chunkedBatchInsert` helper, and `DEDUPE_COFFEES_SQL` against an in-memory SQLite
- `sourceStore.test.ts` — Source list reads and writes; the database is set up before the first read
- `dbInit.test.ts` — `ensureDbInit` runs once for parallel callers and retries after a failure; `migrateSchema` ignores only "duplicate column"
- `siteAuth.test.ts` — `isAuthData` type guard
- `roasterSummary.test.ts` — Source-to-coffee join, active count, letter grouping
- `feedTriage.test.ts` — Two-step triage for failed feeds; which home-page results count as dead
- `feedSuggestions.test.ts` — Repair cards store what the site check found; old dead cards with no reason are removed
- `feedValidator.test.ts` — Feed URL validation
- `feedRepair.test.ts` — Repair decisions, candidate selection, bounded runs, Undo
- `tipUrl.test.ts` — Tip URL validation
- `httpUrl.test.ts` — Only http and https addresses become links on repair cards
- `feedPreview.test.ts` — Preview order, merchandise filter, coffee count, and the reasons for a feed that cannot be read or is a web page
- `tipLink.test.ts` — Tip link gating and admin input validation
- `tipLinkStore.test.ts` — Tip link settings fallback without Turso
- `cronTriageRoute.test.ts` — `/api/cron/triage` auth and run
- `adminSourcesRoute.test.ts` — Rescan options and errors, Undo input checks, Preview only for a suggested feed
- `feedDiscovery.test.ts` — Quick Add feed discovery and its time limit
- `loginRoute.test.ts` — Sign-in with the database down

### End-to-end tests

`npm run test:e2e` builds the app and runs `e2e/app.e2e.ts` against `next start`. `e2e/setup.ts` starts:

- `e2e/hrana-server.mjs`, a small libSQL HTTP server on a temporary SQLite file. The app's database client speaks only HTTP, so a file URL does not work.
- `e2e/mockSites.ts`, four local roaster sites: one working feed, one moved feed, one dead site (nothing listens on its port, 2), and one site behind bot protection (503 with a challenge page).

The tests cover the owner Basic Auth guard and the cross-site write check, visitor login, its error message, and the redirect check (including `/.//host`), the cron routes, the 30-day display window and search, failure reasons, the Run Cron and Rescan buttons and their error messages, automatic repair with Undo, Quick Add by store URL, and the error page during a database outage (a switch in `e2e/hrana-server.mjs`). They need Node 22 or later (`node:sqlite`) and Playwright with Chromium installed, because Playwright is loaded at run time and is not a project dependency. Setup prints the folder that holds the logs and the database.

---

## Build and deploy

```bash
npm run build
npm run start
```

---

## Feed management notes

- Initial source seeds come from `data/sources.json`.
- In Turso mode, seeds are inserted into `feed_sources` only when empty (first init).
- Owner UI supports quick add by store URL via feed auto-discovery.
- Feed discovery tries HTML autodiscovery links first, then common feed paths.

---

## Data retention

Every captured coffee is kept. The site shows only coffees released in the last 30 days:

- A refresh captures entries released in the last 30 days (`RELEASE_WINDOW_DAYS` in `src/lib/constants.ts`).
- Stored coffees are never deleted for age. `getCoffees()` (`RECENT_COFFEES_SQL`) returns only rows whose ISO release date is inside the window, so the table, search, filters and the roasters page show the same window.
- A coffee shows only while a listing that is on has its roaster's name (outer spaces and ASCII letter case ignored). Remove or turn off a listing and its coffees leave the site at once, unless another listing that is on has the same name. The rows are kept, and adding the listing back under the same name shows them again. Adding or editing a listing clears its feed's stored ETag and Last-Modified, so the next refresh downloads the feed in full and stores its coffees under the listing's current name.
- The store decides if a coffee is for sale. After each cron refresh, `runAvailabilityChecks` checks product pages of listed roasters until 40 seconds after the refresh started: coffees never checked first, newest release first among them, then the longest unchecked. It runs 10 checks at a time, with one request at a time to each store. A store's first request with no answer ends its checks for that run. On Shopify it reads `/products/<handle>.js`: `available: false` or a retired tag means not for sale. It reads the product page only when that address answers 404 or something that is not product JSON. On other stores only a 404 or 410 page means not for sale. A coffee not for sale gets `unavailable_at` and is hidden, but its row is kept. A later check that finds it for sale shows it again. A failed check changes nothing. Merch is not checked.
- A second copy of the same coffee (same roaster name, coffee name, link and release date) is removed. Copies under two roaster names are kept; only the listed one shows.
- Feed result status rows not checked in 30 days are cleaned.

This cleanup is run during cron refresh and manual refresh flows.

---

## Repository map

### Pages and components
- `src/app/page.tsx` — Home page (server component with auth guard).
- `src/app/roasters/page.tsx` — Roasters page (server component with auth guard; loads sources and hands them to `RoasterIndex`).
- `src/app/login/page.tsx` — Login page.
- `src/app/owner/feeds/page.tsx` — Owner feed admin UI and site user management.
- `src/components/CoffeeTable.tsx` — Thin orchestrator that wires the data hook to the table sub-components.
- `src/components/coffee-table/useCoffeeFilters.ts` — Client-side filter/sort state hook.
- `src/components/coffee-table/CoffeeTableFilters.tsx` — Search/filter/refresh control bar.
- `src/components/coffee-table/CoffeeTableHeader.tsx` — Sortable header row.
- `src/components/coffee-table/CoffeeTableRow.tsx` — Single coffee row.
- `src/components/ThemeToggle.tsx` — Dark/light mode toggle.
- `src/components/Footer.tsx` — Shared footer; shows the tip line when the page passes a tip URL.
- `src/components/TipLink.tsx` — Home header tip link, and the shared treatment the admin preview reuses.
- `src/components/RoasterIndex.tsx` — A–Z roaster index with letter jump nav and expandable panels.
- `src/components/roasters/LetterGroup.tsx` — One letter block of roaster names.
- `src/components/roasters/RoasterPanel.tsx` — Expanded coffee list for one roaster.

### API routes
- `src/app/api/coffees/route.ts` — Public coffee API (with auth guard).
- `src/app/api/sources/route.ts` — Public sources + health endpoint (with auth guard).
- `src/app/api/auth/login/route.ts` — Login endpoint.
- `src/app/api/auth/logout/route.ts` — Logout endpoint.
- `src/app/api/admin/sources/*` — Owner source management APIs.
- `src/app/api/admin/site-auth/route.ts` — Site user management API.
- `src/app/api/admin/tip-link/route.ts` — Tip link settings API (read and save).
- `src/app/api/cron/route.ts` — Scheduled refresh endpoint.
- `src/app/api/cron/triage/route.ts` — Scheduled automatic feed repair endpoint.

### Auth and security
- `src/middleware.ts` — Auth middleware with fail-closed error handling. Next.js loads middleware only from `src/` because the app lives in `src/app`; a file at the repo root is ignored, and `middleware.test.ts` fails if one appears there.
- `src/lib/authGuard.ts` — Shared auth guard for server components and API routes.
- `src/lib/session.ts` — HMAC-SHA-256 cookie session management.
- `src/lib/crypto.ts` — Password hashing (SHA-256 + salt) with constant-time comparison.
- `src/lib/siteAuthStore.ts` — Site user management abstraction (DB or file-based).
- `src/lib/siteAuth.ts` — File-based user store fallback (`data/local-auth.json`).

### Feed pipeline
- `src/lib/feedFetcher.ts` — Concurrent feed fetch orchestration.
- `src/lib/feedParser.ts` — Atom/RSS parsing and normalization (delegates extraction to helpers).
- `src/lib/availability.ts` — Product page checks that hide coffees the store no longer sells.
- `src/lib/feedParserHelpers.ts` — Pure helpers for image, price, and text extraction.
- `src/lib/feedDiscovery.ts` — Store URL to feed URL discovery (logs failures via `logger`).
- `src/lib/heuristics.ts` — Coffee type, process, tasting note and merchandise logic. A product is merch by whole words: a merch category in its title or product type, a merch item in its product type, a merch category in a tag, or a merch word in its title. When the product type names coffee, tags are not read and title words that also name coffees (filter, bag, pouch, cup, class, brewer) do not count, so "Filter Roast" and "5lb Bag" stay coffees.
- `src/lib/heuristicsData.ts` — Static vocabularies and regexes consumed by `heuristics.ts`.
- `src/lib/logger.ts` — Tiny console wrapper, silent under Vitest.

### Data and storage
- `src/lib/db.ts` — Turso schema and persistence helpers (uses `chunkedBatchInsert`).
- `src/lib/sourceStore.ts` — Unified source storage abstraction. It calls `ensureDbInit` from `db.ts`, which sets up the schema once per process.
- `src/lib/sources.ts` — In-memory source/health state.
- `src/lib/fallback.ts` — Fallback coffee data when feeds are unavailable.
- `data/sources.json` — Seed source list.

### Utilities
- `src/lib/types.ts` — Shared TypeScript types.
- `src/lib/formatters.ts` — Date and text formatting.
- `src/lib/noteColors.ts` — Tasting note color mapping.
- `src/lib/coffeeFilters.ts` — Client-side filtering logic.
- `src/lib/constants.ts` — App constants.
- `src/lib/apiResponse.ts` — Validates a `/api/coffees` response before the hook stores it.
- `src/hooks/useCoffeeData.ts` — Client data fetching hook (with 401 redirect).

### Configuration
- `vitest.config.ts` — Test configuration.
- `next.config.mjs` — Next.js configuration.
- `vercel.json` — Cron schedule config.
- `.env.example` — Documented environment variables.

---

## Deployment notes

- Project is configured for Vercel cron at `0 6 * * *` (UTC) hitting `/api/cron`, and `0 8 * * *` hitting `/api/cron/triage`. The Hobby plan allows each cron to run once a day, at any time within its hour.
- Ensure environment variables are set in deployment environment (see [Environment variables](#environment-variables)).
- If using Turso, verify DB URL/token and connectivity before enabling cron.
- Site protection activates automatically when `OWNER_PASSWORD` is set — no extra toggle needed.

---

## Current limitations / future improvements

- Feed parsing quality can vary across non-standard source formats.
- Additional source-specific adapters and quality metrics are planned (see `docs/feed-data-quality-plan.md`).

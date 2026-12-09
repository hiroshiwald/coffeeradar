## Modules

| File | Purpose | Key Exports |
|------|---------|-------------|
| `src/lib/types.ts` | Shared TypeScript interfaces for the entire app | `FeedSource`, `CoffeeEntry`, `SiteUser`, `ApiResponse` |
| `src/lib/constants.ts` | Global configuration constants | `FEED_CONCURRENCY` (25), `FEED_TIMEOUT_MS` (5000), `RELEASE_WINDOW_DAYS` (30) |
| `src/lib/db.ts` | Turso (libSQL) persistence layer — schema, queries, migrations | `DEDUPE_COFFEES_SQL`, `RECENT_COFFEES_SQL`, `hasTurso()`, `initDb()`, `getCoffees()`, `getFeedHealth()`, `getFeedSources()`, `upsertCoffees()`, `saveFeedHealth()`, `saveFeedResults()`, `SAVE_FEED_RESULT_SQL`, `getFeedFailures()`, `cleanOldData()`, `listCoffeesToCheck()`, `saveAvailability()`, `upsertFeedSource()`, `updateFeedSource()`, `removeFeedSource()`, `toggleFeedSource()`, `upsertFeedSuggestion()`, `listFeedSuggestions()`, `deleteFeedSuggestion()`, `dbGetSiteUsers()`, `dbGetSiteUserByUsername()`, `dbAddSiteUser()`, `dbRemoveSiteUser()`, `dbGetSettings()`, `dbSetSetting()`, `ensureDbInit()`, `chunkedBatchInsert()` |
| `src/lib/sources.ts` | In-memory store factory for dev without Turso — closure-based, no module-level mutable state | `createInMemoryStore()`, `InMemoryStore` |
| `src/lib/sourceStore.ts` | Storage abstraction — delegates to DB or in-memory; owns private singleton store | `listMasterSources()`, `listEnabledMasterSources()`, `addOrUpdateMasterSource()`, `editMasterSource()`, `removeMasterSource()`, `toggleMasterSource()`, `getSourceHealth()`, `getSourceFailures()`, `setSourceHealth()` |
| `src/lib/feedFilters.ts` | Pure helpers for feed health classification and source filtering | `getHealthStatus()`, `computeHealthCounts()`, `filterSources()`, `describeFailure()`, `describeRepairRun()`, `describeSiteCheck()` |
| `src/lib/siteAuth.ts` | File-based user store fallback (reads/writes `data/local-auth.json`) | `memGetSiteUsers()`, `memGetSiteUserByUsername()`, `memAddSiteUser()`, `memRemoveSiteUser()` |
| `src/lib/siteAuthStore.ts` | Auth storage abstraction — delegates to DB or file-based store | `hasPersistentSiteAuthStore()`, `listSiteUsers()`, `addSiteUser()`, `removeSiteUser()`, `validateSiteUser()` |
| `src/lib/authGuard.ts` | Auth validation for server components and API routes | `checkSiteAuth()`, `checkSiteAuthFromRequest()` |
| `src/lib/session.ts` | HMAC-SHA-256 cookie session management (7-day expiry) | `createSessionCookie()`, `validateSessionCookie()`, `clearSessionCookie()`, `getSessionCookieName()` |
| `src/lib/crypto.ts` | Password hashing with SHA-256 and random salt | `hashPassword()`, `verifyPassword()` |
| `src/lib/feedFetcher.ts` | Concurrent feed orchestration with batching and deduplication; `deduplicateEntries` keeps the newest entry per ID, `recentNewestFirst` applies the 30-day window | `fetchAllFeeds()` |
| `src/lib/feedParser.ts` | Atom/RSS parsing and normalization into `CoffeeEntry` | `parseFeed()`, `parseAtomFeed()`, `parseRssFeed()` |
| `src/lib/feedParserHelpers.ts` | Pure extraction helpers for XML text, images, prices, and entry links | `deepText()`, `extractImage()`, `extractProductType()`, `extractShopifyPrice()`, `extractShopifyTags()`, `resolveLink()` |
| `src/lib/heuristics.ts` | Coffee metadata detection — type, process, tasting notes, price, merch, retired tags | `detectType()`, `detectProcess()`, `extractNotes()`, `extractPrice()`, `isMerchandise()`, `hasRetiredTag()` |
| `src/lib/heuristicsData.ts` | Static vocabularies — origins, processes, note words, merch keywords | `ORIGINS`, `PROCESS_MAP`, `NOTE_PATTERNS`, `NOTE_WORDS`, `TEXTURE_NOTE_WORDS`, `MERCH_KEYWORDS`, `COFFEE_NAME_MERCH_KEYWORDS`, `MERCH_TAG_WORDS`, `MERCH_PRODUCT_TYPES`, `MERCH_TYPE_ITEMS`, `COFFEE_TYPE_WORDS`, `RETIRED_TAGS` |
| `src/lib/feedDiscovery.ts` | Discovers feed URLs from store URLs via autodiscovery and common paths; fetches each step's candidates at once, about 15 s at worst | `discoverFeedFromStoreUrl()` |
| `src/lib/feedTriage.ts` | Two-step triage for one failed feed: home-page check (alive, dead on strong evidence only, or blocked), then feed probing | `triageFailedFeed()`, `buildFeedUrls()` |
| `src/lib/feedRepair.ts` | Bounded repair runner for failed feeds — picks candidates, triages, validates, saves cards or applies changes | `runRepair()`, `decideRepair()`, `selectCandidates()`, `undoAutoReplace()`, `REPAIR_BUDGET_MS`, `FEED_REPAIR_BUDGET_MS`, `AUTO_REPLACE_MIN_FAILURES`, `AUTO_DISABLE_MIN_FAILURES` |
| `src/lib/feedValidator.ts` | Validates feed URL returns parseable XML with entries; bounded fetch shared with feedDiscovery and feedPreview | `validateFeedUrl()`, `fetchBody()`, `looksLikeFeed()` |
| `src/lib/feedPreview.ts` | The newest coffees in a suggested feed, for the owner's Preview button | `previewFeed()`, `PREVIEW_LIMIT` |
| `src/lib/coffeeFilters.ts` | Client-side filtering and sorting logic | `filterCoffees()`, `sortCoffees()`, `countNotes()` |
| `src/lib/roasterSummary.ts` | Joins feed sources to coffees for the roasters index | `summarizeRoasters()`, `countActive()`, `groupLetter()`, `groupByLetter()` |
| `src/lib/tipUrl.ts` | Validates the optional tip URL | `getTipUrl()` |
| `src/lib/httpUrl.ts` | Keeps a URL only if it is http or https, for links built from crawled text | `toHttpUrl()` |
| `src/lib/tipLink.ts` | Tip link gate — toggle then `getTipUrl()` — and admin input validation | `resolveTipUrl()`, `validateTipLinkInput()`, `TIP_URL_MAX_LENGTH` |
| `src/lib/tipLinkStore.ts` | Tip link settings — `site_settings` rows, env default, in-process fallback | `readTipLinkSettings()`, `writeTipLinkSettings()` |
| `src/lib/apiResponse.ts` | Validates `/api/coffees` and `preview_feed` replies at the client boundary; rejects error statuses and malformed bodies | `readApiResponse()`, `isFeedPreview()` |
| `src/lib/noteColors.ts` | Maps tasting note names to Tailwind color classes | `getNoteColor()` |
| `src/lib/formatters.ts` | Date and text formatting utilities | `timeAgo()`, `formatDate()`, `formatHostname()`, `formatPreviewLine()` |
| `src/lib/logger.ts` | Console wrapper, silent under test | `logger` |
| `src/lib/refresh.ts` | One full refresh: fetch, store coffees and feed health, clean up, check product pages | `runRefresh()` |
| `src/lib/availability.ts` | Checks product pages (Shopify `.js` JSON, else the page status) and saves which coffees are not for sale | `runAvailabilityChecks()`, `checkAvailability()`, `judgeShopifyProduct()`, `judgePageStatus()`, `shopifyProductJsonUrl()` |
| `src/lib/safeRedirect.ts` | Keeps the `/login?redirect=` target on this site | `safeRedirectPath()` |
| `src/lib/fallback.ts` | Demo data when feeds are unavailable | `FALLBACK_COFFEES` |
| `src/app/page.tsx` | Home page — renders coffee table with auth guard | Server component |
| `src/app/login/page.tsx` | Login page; shows an error and re-enables the button on any failed reply | Client component |
| `src/app/roasters/page.tsx` | Roasters page — auth guard, loads sources via `listEnabledMasterSources()` | Server component |
| `src/app/owner/feeds/page.tsx` | Admin panel orchestrator — delegates to extracted hooks and components | Client component |
| `src/app/layout.tsx` | Root layout; inline `<head>` scripts for the dark theme and the Microsoft Clarity tag (project `zpiise5vuf`); the tag does not load when `navigator.webdriver` is true or the user agent has `HeadlessChrome` | Server component |
| `src/app/error.tsx` | Error page for any page that fails to render, for example during a database outage; "Try again" refreshes and re-renders | Client component |
| `src/app/api/coffees/route.ts` | Public API — serves cached coffees, optional manual refresh | `GET` handler |
| `src/app/api/cron/route.ts` | Cron endpoint — fetches all feeds, persists, cleans old data | `GET` handler (bearer token auth) |
| `src/app/api/cron/triage/route.ts` | Daily automatic feed repair — `runRepair()` with auto-apply | `GET` handler (requires `CRON_SECRET`) |
| `src/app/api/auth/login/route.ts` | Login endpoint — validates credentials (owner first, without the database), sets session cookie, 503 JSON when the user store fails | `POST` handler |
| `src/app/api/auth/logout/route.ts` | Logout endpoint — clears session cookie | `POST` handler |
| `src/app/api/admin/sources/route.ts` | Admin source management — CRUD, discovery, triage, suggestions; POST dispatches to 11 module-private action handlers | `GET`, `POST` handlers |
| `src/app/api/admin/sources/csv/route.ts` | Exports source list as CSV | `GET` handler |
| `src/app/api/admin/site-auth/route.ts` | Admin user management — list, add, remove site users | `GET`, `POST` handlers |
| `src/app/api/admin/refresh/route.ts` | Owner Run cron button — runs `runRefresh()` behind the owner Basic Auth | `POST` handler |
| `src/app/api/admin/tip-link/route.ts` | Tip link settings — read and save the toggle and URL | `GET`, `POST` handlers |
| `src/components/CoffeeTable.tsx` | Main UI orchestrator — data fetching, filtering, rendering | Client component |
| `src/components/Footer.tsx` | Shared footer — version line, plus the tip line when the page passes a tip URL | Server-safe component |
| `src/components/TipLink.tsx` | Home header tip link, and the treatment the admin preview reuses | Client-safe component |
| `src/components/RoasterIndex.tsx` | A–Z roaster index — letter jump nav, expandable panels | Client component |
| `src/components/roasters/LetterGroup.tsx` | One letter block of roaster names | Client component |
| `src/components/roasters/RoasterPanel.tsx` | Expanded coffee list for one roaster | Client component |
| `src/components/coffee-table/CoffeeTableFilters.tsx` | Search, type/process/note filters, merch toggle, refresh | Client component |
| `src/components/coffee-table/CoffeeTableHeader.tsx` | Sortable table column headers | Client component |
| `src/components/coffee-table/CoffeeTableRow.tsx` | Single coffee entry row with note color-coding | Client component |
| `src/components/coffee-table/useCoffeeFilters.ts` | Filter and sort state management hook | `useCoffeeFilters()` |
| `src/components/owner-feeds/AddFeedForm.tsx` | Manual feed URL entry form | Client component |
| `src/components/owner-feeds/FeedFilterBar.tsx` | Health-status filter tabs and rescan button | Client component |
| `src/components/owner-feeds/FeedSourceItem.tsx` | Single feed source row with toggle, edit and remove controls | Client component |
| `src/components/owner-feeds/EditSourceForm.tsx` | Edit form for one listing's name, feed URL and website; stays open when the server refuses | Client component |
| `src/components/owner-feeds/FeedSuggestionCard.tsx` | Dispatches to the correct suggestion card variant | Client component |
| `src/components/owner-feeds/OwnerPageHeader.tsx` | Admin page title bar with counts and cron/export buttons | Client component |
| `src/components/owner-feeds/QuickAddForm.tsx` | Store URL entry with auto-discovery | Client component |
| `src/components/owner-feeds/SiteAccessControl.tsx` | User management form and user list | Client component |
| `src/components/owner-feeds/TipLinkControl.tsx` | Tip link card — state label, switch, URL field, live preview | Client component |
| `src/components/owner-feeds/SourceList.tsx` | Renders filtered feed source list with suggestion cards | Client component |
| `src/components/owner-feeds/SuggestionCards.tsx` | Recommendation/deletion/manual-review card variants | Client component |
| `src/components/owner-feeds/useOwnerActions.ts` | Admin action dispatcher hook (add, edit, remove, toggle, etc.); `doAction` resolves true when the server accepted | `useOwnerActions()` |
| `src/components/owner-feeds/useOwnerAuth.ts` | Site auth state and user management hook | `useOwnerAuth()` |
| `src/components/owner-feeds/useOwnerCron.ts` | Run Cron button hook | `useOwnerCron()` |
| `src/components/owner-feeds/useOwnerRescan.ts` | Rescan button hook; reloads the list after every run | `useOwnerRescan()` |
| `src/components/owner-feeds/useFeedPreview.ts` | Preview button hook on the Recommend add card; never rejects | `useFeedPreview()` |
| `src/components/owner-feeds/useOwnerFilters.ts` | Source search and health-filter state hook | `useOwnerFilters()` |
| `src/components/owner-feeds/useOwnerSources.ts` | Source list fetching and suggestion state hook | `useOwnerSources()` |
| `src/components/owner-feeds/useOwnerTipLink.ts` | Tip link settings state, optimistic toggle, save hook | `useOwnerTipLink()` |
| `src/components/ThemeToggle.tsx` | Dark/light mode toggle | Client component |
| `src/hooks/useCoffeeData.ts` | Data fetching hook for `/api/coffees` | `useCoffeeData()` |
| `src/middleware.ts` | Route protection — Basic Auth for `/owner` and `/api/admin`, redirects unauthenticated users, 401 for API | Next.js middleware |
| `data/sources.json` | Seed list of curated coffee roaster feed URLs | JSON data |

## Invariants

**Authentication**
- Site protection is enabled when `OWNER_PASSWORD` env var is set (unless `SITE_PROTECTION_ENABLED=false`)
- Three auth layers enforce defense-in-depth: middleware, server component guards, API route guards
- Owner credentials (env vars) always work as fallback and cannot be revoked via UI
- Sessions expire after 7 days; cookies use HMAC-SHA-256 signatures with constant-time comparison
- Middleware is fail-closed — all exceptions deny access

**Database**
- `feed_sources.url` is the primary key (unique)
- `coffees.id` is a stable SHA1 hash of (roaster, link, publishedAt, title) — ensures deduplication across runs
- `feed_health` is a singleton row (id=1), upserted each refresh
- `feed_results` holds one row per feed URL, upserted each run. `fail_reason` and `fail_count` (consecutive failed runs, reset on success) record why a feed fails; a 304 run keeps the stored ETag and Last-Modified; adding or editing a listing clears them for its URL
- `site_users.username` is the primary key (unique)
- Coffees are never deleted for age. `getCoffees()` shows only ISO-dated rows released in the last `RELEASE_WINDOW_DAYS` (30) whose roaster is the name of a listing that is on. `cleanOldData()` removes duplicate coffees and feed result rows not checked in 30 days
- Batch inserts are chunked to 50 items to avoid SQL payload limits

**Feed Processing**
- Max 25 concurrent feed fetches; each has a 5-second timeout
- Same coffee from multiple sources keeps the newest date
- Empty entry arrays mark a feed as errored
- Feeds must be valid XML with at least one entry/item to pass validation

**Data Flow**
- Public API reads cached data; `?refresh=true` triggers a write-then-read cycle
- Cron endpoint (`/api/cron`) is the authoritative refresh path, protected by bearer token (`CRON_SECRET`)
- Sources are soft-deleted via toggle; admin must explicitly remove

## Boundaries

**API Routes → Library**
- `/api/coffees` → `authGuard`, `db` (getCoffees, getFeedHealth), `feedFetcher` (on manual refresh), `fallback`
- `/api/cron`, `/api/admin/refresh` → `refresh` (runRefresh) → `db` (initDb, upsertCoffees, saveFeedHealth, saveFeedResults, cleanOldData), `feedFetcher`
- `/api/auth/login` → `siteAuthStore` (validateSiteUser), `session` (createSessionCookie)
- `/api/auth/logout` → `session` (clearSessionCookie)
- `/api/admin/sources` → `sourceStore`, `db` (feed suggestions), `feedDiscovery`, `feedRepair`
- `/api/cron/triage` → `feedRepair` → `feedTriage`, `feedValidator`, `sourceStore`, `db` (feed suggestions, saveFeedResults)
- `/api/admin/site-auth` → `siteAuthStore`, `crypto`

**Storage Abstraction**
- `sourceStore` → `db` (if Turso available) or `sources` (in-memory fallback)
- `siteAuthStore` → `db` (if Turso available) or `siteAuth` (file-based fallback)

**Frontend → Backend**
- `useCoffeeData` hook → `GET /api/coffees`
- `CoffeeTable` → `useCoffeeData`, `useCoffeeFilters`, `coffeeFilters`
- Admin page → `GET/POST /api/admin/sources`, `GET/POST /api/admin/site-auth`, `GET/POST /api/admin/tip-link`
- Login page → `POST /api/auth/login`

**External Services**
- `feedFetcher` / `feedParser` → external RSS/Atom feed URLs (outbound HTTP)
- `feedDiscovery` / `feedTriage` → external store URLs (outbound HTTP)
- `db` → Turso cloud database (libSQL over HTTP)
- Vercel cron → `GET /api/cron` (daily at 06:00 UTC) and `GET /api/cron/triage` (daily at 08:00 UTC)

**Middleware**
- `src/middleware.ts` intercepts all routes except `/login`, `/api/auth/*`, `/api/cron*`, and static assets
- `/owner/*` and `/api/admin/*` have no other guard: the route handlers do not check the caller. The file must stay in `src/`, because Next.js ignores a root-level `middleware.ts` when the app lives in `src/app`
- Delegates to `session.validateSessionCookie()` and `siteAuthStore`

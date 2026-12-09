// End-to-end tests against the production build. The steps run in order and
// share one database: feeds fail run after run until the repair cron acts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FRESH_COFFEES, MOVED_COFFEE, RETIRED_COFFEE } from "./mockSites";
import { OWNER } from "./setup";
import {
  appUrl, basicAuth, chromium, db, failureCount, getJson, postOwnerAction, runCron, runTriage,
  sessionCookie, setDatabaseOutage, sites, sourceByName, useOnlyMockSources,
} from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;
const ARCHIVED_COFFEE = "Archive Lot Sumatra";
const REMOVED_COFFEE = "Rwanda Removed Lot";
const SOLD_OUT_COFFEE = "Peru Sold Out Lot";

let browser: any;

// An owner page in a browser that sends the owner's Basic Auth credentials.
async function ownerPage(): Promise<any> {
  const context = await browser.newContext({ httpCredentials: OWNER });
  const page = await context.newPage();
  await page.goto(`${appUrl}/owner/feeds`);
  await page.getByText(sites.moved.name).first().waitFor();
  return page;
}

// A repair card, found by its title line; the card is the title's parent.
function cardFor(page: any, title: string): any {
  return page.getByText(title, { exact: true }).locator("..");
}

async function signedInContext(): Promise<any> {
  const [name, ...value] = (await sessionCookie()).split("=");
  const context = await browser.newContext();
  await context.addCookies([{ name, value: value.join("="), url: appUrl }]);
  return context;
}

async function visibleCoffeeNames(): Promise<string[]> {
  const res = await getJson("/api/coffees", { Cookie: await sessionCookie() });
  expect(res.status).toBe(200);
  return res.body.coffees.map((c: { coffee: string }) => c.coffee);
}

beforeAll(async () => {
  await useOnlyMockSources();
  // A coffee captured 45 days ago: it must stay stored but never be shown.
  const old = new Date(Date.now() - 45 * DAY_MS).toISOString();
  await db().execute({
    sql: `INSERT INTO coffees (id, roaster, coffee, link, date, created_at)
          VALUES ('archived-1', ?, ?, ?, ?, datetime('now', '-45 days'))`,
    args: [sites.fresh.name, ARCHIVED_COFFEE, `${sites.fresh.website}/products/archive`, old],
  });
  // Two recent coffees the store no longer sells: one product page is gone, one
  // is sold out. The first refresh must hide both.
  for (const [id, coffee, slug] of [["removed-1", REMOVED_COFFEE, "removed"], ["sold-out-1", SOLD_OUT_COFFEE, "sold-out-lot"]]) {
    await db().execute({
      sql: `INSERT INTO coffees (id, roaster, coffee, link, date) VALUES (?, ?, ?, ?, ?)`,
      args: [id, sites.fresh.name, coffee, `${sites.fresh.website}/products/${slug}`, new Date(Date.now() - 2 * DAY_MS).toISOString()],
    });
  }
  browser = await chromium().launch();
});

afterAll(async () => {
  await browser?.close();
});

describe("owner area guard (src/middleware.ts)", () => {
  it.each(["/owner/feeds", "/api/admin/sources", "/api/admin/site-auth"])("asks for Basic Auth on %s", async (path) => {
    const res = await getJson(path);
    expect(res.status).toBe(401);
    const head = await fetch(`${appUrl}${path}`, { redirect: "manual" });
    expect(head.headers.get("www-authenticate")).toMatch(/^Basic/);
  });

  it("rejects a wrong password and accepts the owner", async () => {
    expect((await getJson("/api/admin/sources", basicAuth(OWNER.username, "wrong"))).status).toBe(401);
    const ok = await getJson("/api/admin/sources", basicAuth());
    expect(ok.status).toBe(200);
    expect(ok.body.sources.map((s: { name: string }) => s.name).sort()).toEqual(["Blocked Roaster", "Dead Roaster", "Fresh Roaster", "Moved Roaster"]);
  });

  it("does not let an anonymous caller add a site user", async () => {
    const res = await fetch(`${appUrl}/api/admin/site-auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add_user", username: "intruder", password: "intruder-pass" }),
    });
    expect(res.status).toBe(401);
  });

  it.each<Record<string, string>>([
    { Origin: "https://attacker.example" },
    { "Sec-Fetch-Site": "cross-site" },
  ])("refuses an owner write sent from another site: %o", async (crossSite) => {
    const res = await fetch(`${appUrl}/api/admin/site-auth`, {
      method: "POST",
      headers: { ...basicAuth(), "Content-Type": "application/json", ...crossSite },
      body: JSON.stringify({ action: "add_user", username: "csrf-victim", password: "csrf-pass" }),
    });
    expect(res.status).toBe(403);
    const list = await getJson("/api/admin/site-auth", basicAuth());
    expect(list.body.users.map((u: { username: string }) => u.username)).not.toContain("csrf-victim");
  });

  it("keeps both cron endpoints behind the bearer token", async () => {
    expect((await getJson("/api/cron")).status).toBe(401);
    expect((await getJson("/api/cron/triage")).status).toBe(401);
    expect((await getJson("/api/cron/triage", { Authorization: "Bearer wrong" })).status).toBe(401);
  });
});

describe("visitor login", () => {
  it("sends a visitor to the login page and back to the page they asked for", async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${appUrl}/roasters`);
    expect(new URL(page.url()).pathname).toBe("/login");
    expect(new URL(page.url()).searchParams.get("redirect")).toBe("/roasters");
    await page.getByPlaceholder("Username").fill(OWNER.username);
    await page.getByPlaceholder("Password").fill(OWNER.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    // Local `next start` builds redirects on "localhost", so compare paths only.
    await page.waitForURL((url: URL) => url.pathname === "/roasters");
  });

  it("shows an error and lets the visitor try again when sign-in gets no JSON reply", async () => {
    const page = await (await browser.newContext()).newPage();
    await page.route(`${appUrl}/api/auth/login`, (route: any) =>
      route.fulfill({ status: 502, contentType: "text/html", body: "<html>Bad Gateway</html>" }));
    await page.goto(`${appUrl}/login`);
    await page.getByPlaceholder("Username").fill(OWNER.username);
    await page.getByPlaceholder("Password").fill(OWNER.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByText("Sign-in failed: the server did not answer. Try again in a few minutes.").waitFor();
    await expect.poll(() => page.getByRole("button", { name: "Sign in" }).isEnabled(), { timeout: 10_000 }).toBe(true);
  });

  it.each(["//evil.example/steal", "/.//evil.example/steal"])("ignores a redirect to another site: %s", async (target) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${appUrl}/login?redirect=${encodeURIComponent(target)}`);
    await page.getByPlaceholder("Username").fill(OWNER.username);
    await page.getByPlaceholder("Password").fill(OWNER.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(`${appUrl}/`);
    expect(new URL(page.url()).origin).toBe(appUrl);
  });
});

describe("Clarity tag (src/app/layout.tsx)", () => {
  const TAG_URL = "https://www.clarity.ms/tag/zpiise5vuf";
  const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36";
  const HEADLESS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) HeadlessChrome/120.0.0.0 Safari/537.36";

  // Playwright sets navigator.webdriver to true; the init script sets it to false.
  it.each([
    ["webdriver on, browser user agent: not loaded", true, BROWSER_UA, []],
    ["webdriver off, HeadlessChrome user agent: not loaded", false, HEADLESS_UA, []],
    ["webdriver off, browser user agent: loaded", false, BROWSER_UA, [TAG_URL]],
  ])("%s", async (_label, webdriver, userAgent, expected) => {
    const context = await browser.newContext({ userAgent });
    if (!webdriver) {
      await context.addInitScript(() => Object.defineProperty(navigator, "webdriver", { get: () => false }));
    }
    // Record each Clarity request and abort it: test sessions never reach the real project.
    const requested: string[] = [];
    await context.route(/clarity\.ms/, (route: any) => {
      requested.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(`${appUrl}/login`);
    expect(requested).toEqual(expected);
  });
});

describe("refresh, retention and the 30-day display window", () => {
  it("shows recent coffees before a refresh has checked them", async () => {
    expect(await visibleCoffeeNames()).toEqual(expect.arrayContaining([REMOVED_COFFEE, SOLD_OUT_COFFEE]));
  });

  it("stores the working feed's coffees and records why the others failed", async () => {
    const summary = await runCron();
    expect(summary).toMatchObject({ ok: true, inserted: 2, checked: 4, unavailable: 2, healthy: 1, failed: 3, total: 4 });
    expect(await failureCount(sites.moved.feed)).toEqual({ reason: "http_404", count: 1 });
    expect(await failureCount(sites.dead.feed)).toEqual({ reason: "network", count: 1 });
    expect(await failureCount(sites.blocked.feed)).toEqual({ reason: "http_503", count: 1 });
  });

  it("keeps the 45-day-old coffee in the database but does not show it", async () => {
    const stored = await db().execute({ sql: "SELECT COUNT(*) AS n FROM coffees WHERE coffee = ?", args: [ARCHIVED_COFFEE] });
    expect(Number(stored.rows[0].n)).toBe(1);
    const names = await visibleCoffeeNames();
    expect(names).toEqual(expect.arrayContaining(FRESH_COFFEES));
    expect(names).not.toContain(ARCHIVED_COFFEE);
  });

  it("hides coffees the store no longer sells and keeps them stored", async () => {
    const stored = await db().execute("SELECT unavailable_at FROM coffees WHERE id IN ('removed-1', 'sold-out-1')");
    expect(stored.rows.map((r) => r.unavailable_at)).toEqual([expect.any(String), expect.any(String)]);
    const names = await visibleCoffeeNames();
    expect(names).not.toContain(REMOVED_COFFEE);
    expect(names).not.toContain(SOLD_OUT_COFFEE);
  });

  it("never stores a feed entry the roaster tagged as archived", async () => {
    const stored = await db().execute({ sql: "SELECT COUNT(*) AS n FROM coffees WHERE coffee = ?", args: [RETIRED_COFFEE] });
    expect(stored.rows[0].n).toBe(0);
  });

  it("does not find the old coffee with search", async () => {
    const page = await (await signedInContext()).newPage();
    await page.goto(appUrl);
    const search = page.getByPlaceholder("Search coffees, roasters, notes...");
    await search.fill("Kenya");
    await page.getByText(FRESH_COFFEES[0]).first().waitFor();
    await search.fill("Archive Lot");
    await page.waitForTimeout(300);
    expect(await page.getByText(ARCHIVED_COFFEE).count()).toBe(0);
  });
});

describe("owner page: failure reasons, Run Cron and Rescan", () => {
  it("shows why a feed fails", async () => {
    const page = await ownerPage();
    await page.getByText("HTTP 404, 1 run").waitFor();
    await page.getByText("Network error, 1 run").waitFor();
    await page.getByText("HTTP 503, 1 run").waitFor();
  });

  it("runs a refresh from the Run Cron button", async () => {
    const page = await ownerPage();
    await page.getByRole("button", { name: "Run Cron" }).click();
    await page.getByText(/Cron done: \d+ coffees inserted, \d+ of \d+ checked not for sale, 1\/4 feeds healthy\./).waitFor();
    expect((await failureCount(sites.moved.feed))?.count).toBe(2);
  });

  it("reports a Run Cron reply that is not JSON and lets the owner try again", async () => {
    const page = await ownerPage();
    await page.route(`${appUrl}/api/admin/refresh`, (route: any) =>
      route.fulfill({ status: 504, contentType: "text/html", body: "<html>Gateway Timeout</html>" }));
    const button = page.getByRole("button", { name: "Run Cron" });
    await button.click();
    await page.getByText("Cron failed: the server did not return a valid response.").waitFor();
    await expect.poll(() => button.isEnabled(), { timeout: 10_000 }).toBe(true);
  });

  it("reports owner actions the server never answered", async () => {
    const page = await ownerPage();
    // Only the writes fail; the page can still reload its list.
    await page.route(`${appUrl}/api/admin/sources`, (route: any) =>
      route.request().method() === "POST" ? route.abort() : route.continue());
    await page.getByRole("button", { name: "Remove" }).first().click();
    await page.getByText("Action failed: the server did not return a valid response.").waitFor();
    await page.getByRole("button", { name: /^Failed \(/ }).click();
    const rescan = page.getByRole("button", { name: "Rescan failed feeds" });
    await rescan.click();
    await page.getByText("Rescan failed: the server did not return a valid response.").waitFor();
    await rescan.waitFor();
    await expect.poll(() => rescan.isEnabled(), { timeout: 10_000 }).toBe(true);
    expect((await getJson("/api/admin/sources", basicAuth())).body.sources).toHaveLength(4);
  });

  it("suggests fixes from Rescan without changing the feed list", async () => {
    const page = await ownerPage();
    // The Rescan button is shown under the Failed filter only.
    await page.getByRole("button", { name: /^Failed \(/ }).click();
    await page.getByRole("button", { name: "Rescan failed feeds" }).click();
    await page.getByText("Checked 3 of 3 failed feeds: 1 have a replacement to approve, 1 look dead, 1 need manual review.").waitFor();
    await cardFor(page, "Recommend add: discovered working feed").waitFor();
    await cardFor(page, "Recommend deletion: site appears dead").getByText("The site's server refused the connection.").waitFor();
    // Bot protection (503 and a challenge page) is not evidence of a dead site.
    await cardFor(page, "Manual review needed").getByText(/HTTP 503\). It may be down for a while, or it may block automated checks\./).waitFor();
    expect(await cardFor(page, "Recommend deletion: site appears dead").count()).toBe(1);
    // The owner can open the suggested feed and the site before approving.
    const feedLink = cardFor(page, "Recommend add: discovered working feed").getByRole("link", { name: sites.moved.replacementFeed });
    expect(await feedLink.getAttribute("href")).toBe(sites.moved.replacementFeed);
    expect(await feedLink.getAttribute("target")).toBe("_blank");
    expect(await feedLink.getAttribute("rel")).toBe("noopener noreferrer");
    const siteLink = cardFor(page, "Recommend deletion: site appears dead").getByRole("link", { name: sites.dead.website });
    expect(await siteLink.getAttribute("href")).toBe(sites.dead.website);
    // Preview lists the newest coffees in the suggested feed, then hides them again.
    const addCard = cardFor(page, "Recommend add: discovered working feed");
    await addCard.getByRole("button", { name: "Preview" }).click();
    await addCard.getByText("Newest coffees in this feed (1 of 1):").waitFor();
    await addCard.getByText(new RegExp(`^${MOVED_COFFEE} · .+ · \\$22\\.00$`)).waitFor();
    await addCard.getByRole("button", { name: "Hide preview" }).click();
    expect(await addCard.getByText("Newest coffees in this feed (1 of 1):").count()).toBe(0);
    expect((await sourceByName(sites.moved.name))?.url).toBe(sites.moved.feed);
  });

  it("keeps a dismissed card dismissed after a reload", async () => {
    const page = await ownerPage();
    const card = cardFor(page, "Recommend add: discovered working feed");
    await card.getByRole("button", { name: "Dismiss" }).click();
    await page.getByText("Saved.").waitFor();
    await page.reload();
    await page.getByText(sites.moved.name).first().waitFor();
    expect(await cardFor(page, "Recommend add: discovered working feed").count()).toBe(0);
  });

  it("reloads the list after a Rescan whose reply fails", async () => {
    const page = await ownerPage();
    // The server runs the scan and saves its cards; only the reply to the browser fails.
    await page.route(`${appUrl}/api/admin/sources`, async (route: any) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fetch();
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Rescan failed: test" }) });
    });
    await page.getByRole("button", { name: /^Failed \(/ }).click();
    await page.getByRole("button", { name: "Rescan failed feeds" }).click();
    await page.getByText("Rescan failed: test").waitFor();
    await cardFor(page, "Recommend add: discovered working feed").waitFor();
  });
});

describe("daily automatic repair (/api/cron/triage)", () => {
  it("replaces a feed after its third failed run and shows an Undo card", async () => {
    await runCron();
    expect((await failureCount(sites.moved.feed))?.count).toBe(3);
    const run = await runTriage();
    expect(run.outcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: sites.moved.name, action: "auto_replaced", newUrl: sites.moved.replacementFeed }),
      expect.objectContaining({ name: sites.dead.name, action: "site_dead", siteCheck: "connection_refused" }),
      expect.objectContaining({ name: sites.blocked.name, action: "manual_review", siteCheck: "http_503" }),
    ]));
    expect((await sourceByName(sites.moved.name))?.url).toBe(sites.moved.replacementFeed);
    const page = await ownerPage();
    await cardFor(page, "Replaced automatically").waitFor();
  });

  it("restores the original feed on Undo and then leaves it alone", async () => {
    const page = await ownerPage();
    await page.getByRole("button", { name: "Undo" }).click();
    await cardFor(page, "Original feed restored").waitFor();
    expect((await sourceByName(sites.moved.name))?.url).toBe(sites.moved.feed);
    const run = await runTriage();
    expect(run.outcomes.map((o: { name: string }) => o.name)).not.toContain(sites.moved.name);
  });

  it("repairs again once the owner turns automatic repair back on", async () => {
    const page = await ownerPage();
    await page.getByRole("button", { name: "Turn automatic repair back on" }).click();
    await page.getByText("Saved.").waitFor();
    const run = await runTriage();
    expect(run.outcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: sites.moved.name, action: "auto_replaced" }),
    ]));
    await runCron();
    expect(await visibleCoffeeNames()).toContain(MOVED_COFFEE);
  });

  it("turns off a dead site after its seventh failed run, but not a site behind bot protection", async () => {
    while (((await failureCount(sites.dead.feed))?.count ?? 0) < 7) await runCron();
    const run = await runTriage();
    expect(run.outcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: sites.dead.name, action: "auto_disabled" }),
      expect.objectContaining({ name: sites.blocked.name, action: "manual_review" }),
    ]));
    expect((await sourceByName(sites.dead.name))?.enabled).toBe(false);
    expect(await failureCount(sites.blocked.feed)).toEqual({ reason: "http_503", count: 7 });
    expect((await sourceByName(sites.blocked.name))?.enabled).toBe(true);
    const page = await ownerPage();
    await cardFor(page, "Turned off automatically").waitFor();
  });

  it("says the feed is on when it is on under a turned-off card", async () => {
    // The same state as an owner who turns the feed back on, or a disable write that failed.
    await db().execute({ sql: "UPDATE feed_sources SET enabled = 1 WHERE url = ?", args: [sites.dead.feed] });
    const page = await ownerPage();
    await cardFor(page, "Site looks dead: automatic repair is off for this feed").waitFor();
    expect(await cardFor(page, "Turned off automatically").count()).toBe(0);
  });
});

// After the steps that read the feed list, because it writes to it. The found feed is Fresh Roaster's
// own, so the add renames that row; the new name proves the write happened.
describe("Quick Add by store URL", () => {
  it("finds a store's feed from its address", async () => {
    const name = `${sites.fresh.name} Quick Add`;
    const page = await ownerPage();
    const form = page.locator("form").filter({ hasText: "Quick Add by Roaster Store URL" });
    await form.getByPlaceholder("Roaster name").fill(name);
    await form.getByPlaceholder("Store URL").fill(sites.fresh.website);
    await form.getByRole("button", { name: "Discover + Add" }).click();
    await page.getByText(`Discovered feed via common path: ${sites.fresh.feed}`).waitFor();
    expect((await sourceByName(name))?.url).toBe(sites.fresh.feed);
  });
});

// After the steps that read the feed list, because these change it.
describe("Edit and Remove a listing", () => {
  it("changes a listing's feed URL in place with Edit and drops the card about the old feed", async () => {
    const newFeed = `${sites.blocked.website}/collections/all-products.atom`;
    const page = await ownerPage();
    await cardFor(page, "Manual review needed").waitFor();
    await page.getByRole("button", { name: `Edit ${sites.blocked.name}` }).click();
    const form = page.getByRole("form", { name: `Edit ${sites.blocked.name}` });
    await form.getByLabel("Feed URL").fill(newFeed);
    await form.getByRole("button", { name: "Save" }).click();
    await page.getByText("Saved.").waitFor();
    await form.waitFor({ state: "detached" });
    expect(await sourceByName(sites.blocked.name)).toMatchObject({ url: newFeed, website: sites.blocked.website, enabled: true });
    // The page never shows a card whose URL no listing has, so check the table.
    const left = await db().execute({ sql: "SELECT COUNT(*) AS n FROM feed_suggestions WHERE source_url = ?", args: [sites.blocked.feed] });
    expect(Number(left.rows[0].n)).toBe(0);
  });

  it("keeps an open Edit form and what the owner typed through a list reload", async () => {
    // Quick Add renamed Fresh Roaster's listing.
    const name = `${sites.fresh.name} Quick Add`;
    const page = await ownerPage();
    await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
    const form = page.getByRole("form", { name: `Edit ${name}`, exact: true });
    await form.getByLabel("Website").fill(`${sites.fresh.website}/typed`);
    await page.getByRole("button", { name: "Run Cron" }).click();
    await page.getByText(/^Cron done:/).waitFor();
    // Run Cron reloads the list after its message.
    await page.waitForLoadState("networkidle");
    expect(await form.getByLabel("Website").inputValue()).toBe(`${sites.fresh.website}/typed`);
  });

  it("keeps the form open when another listing has the feed URL", async () => {
    const before = await sourceByName(sites.moved.name);
    const page = await ownerPage();
    await page.getByRole("button", { name: `Edit ${sites.moved.name}` }).click();
    const form = page.getByRole("form", { name: `Edit ${sites.moved.name}` });
    await form.getByLabel("Feed URL").fill(sites.fresh.feed);
    await form.getByRole("button", { name: "Save" }).click();
    await page.getByText("Another listing already uses this feed URL.").waitFor();
    expect(await form.isVisible()).toBe(true);
    await form.getByRole("button", { name: "Cancel" }).click();
    await form.waitFor({ state: "detached" });
    expect(await sourceByName(sites.moved.name)).toEqual(before);
  });

  it("takes a removed listing's coffees off the site, keeps them stored, and shows them again when it is added back", async () => {
    const moved = await sourceByName(sites.moved.name);
    expect(await visibleCoffeeNames()).toContain(MOVED_COFFEE);
    expect((await postOwnerAction({ action: "remove", url: moved!.url })).status).toBe(200);
    expect(await visibleCoffeeNames()).not.toContain(MOVED_COFFEE);
    const stored = await db().execute({ sql: "SELECT COUNT(*) AS n FROM coffees WHERE coffee = ?", args: [MOVED_COFFEE] });
    expect(Number(stored.rows[0].n)).toBeGreaterThan(0);
    const added = await postOwnerAction({ action: "add", name: sites.moved.name, url: moved!.url, website: sites.moved.website });
    expect(added.status).toBe(200);
    expect(await visibleCoffeeNames()).toContain(MOVED_COFFEE);
  });
});

// Last, because it switches the database off. The session cookie needs no
// database, so the home page renders and fails on its own database read.
describe("database outage", () => {
  it("shows a plain error page with a Try again button that recovers", async () => {
    const page = await (await signedInContext()).newPage();
    await setDatabaseOutage(true);
    try {
      await page.goto(appUrl);
      await page.getByText("This page could not load.").waitFor();
      await page.getByText("Try again in a few minutes.").waitFor();
    } finally {
      await setDatabaseOutage(false);
    }
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByPlaceholder("Search coffees, roasters, notes...").waitFor();
  });
});

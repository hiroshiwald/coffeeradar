import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { triageFailedFeed, buildFeedUrls } from "../feedTriage";

/**
 * Build a fetch stub that looks up (url, method) in a route table.
 * Each route value is either a Response-like object or a function that
 * throws (to simulate network errors).
 */
type RouteEntry =
  | {
      status: number;
      body?: string;
      headers?: Record<string, string>;
      finalUrl?: string;
    }
  | (() => never);

function makeFetch(routes: Record<string, RouteEntry | Record<string, RouteEntry>>) {
  const calls: { url: string; method: string }[] = [];

  const resolve = (url: string, method: string): RouteEntry | undefined => {
    const entry = routes[url];
    if (!entry) return undefined;
    // Entry might be method-specific: { GET: ..., HEAD: ... }
    if (
      typeof entry === "object" &&
      typeof entry !== "function" &&
      !("status" in entry)
    ) {
      return (entry as Record<string, RouteEntry>)[method];
    }
    return entry as RouteEntry;
  };

  const fn = vi.fn(async (input: string, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });

    const route = resolve(url, method);
    if (!route) {
      throw new Error(`ENOTFOUND ${url}`);
    }
    if (typeof route === "function") {
      (route as () => never)();
    }

    const { status, body = "", headers = {}, finalUrl } = route as {
      status: number;
      body?: string;
      headers?: Record<string, string>;
      finalUrl?: string;
    };
    const headerMap = new Map<string, string>();
    for (const [k, v] of Object.entries(headers)) headerMap.set(k.toLowerCase(), v);

    return {
      ok: status >= 200 && status < 300,
      status,
      url: finalUrl ?? url,
      headers: {
        get: (k: string) => headerMap.get(k.toLowerCase()) ?? null,
      },
      text: async () => body,
    } as unknown as Response;
  });

  return { fn, calls };
}

const COFFEE_ATOM = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Ethiopia Yirgacheffe</title>
    <link href="https://ex.com/p/e" />
  </entry>
</feed>`;

const COFFEE_RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item><title>House Blend</title><link>https://ex.com/p/h</link></item>
</channel></rss>`;

const EMPTY_FEED = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom"></feed>`;

const src = (overrides: Partial<{ name: string; url: string; website: string }> = {}) => ({
  name: "Roaster",
  url: "https://ex.com/old.xml",
  website: "https://ex.com",
  ...overrides,
});

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

// What Node's fetch throws: a TypeError whose cause carries the system code.
function fetchError(code: string): () => never {
  return () => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
  };
}

function timeoutError(): never {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
}

describe("triageFailedFeed — step 1 (site check)", () => {
  it.each([
    ["dns_not_found", fetchError("ENOTFOUND")],
    ["connection_refused", fetchError("ECONNREFUSED")],
  ])("recommends deletion when the root fetch fails with %s", async (siteCheck, fail) => {
    const { fn } = makeFetch({ "https://ex.com": fail });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("recommend_deletion");
    expect(r.siteCheck).toBe(siteCheck);
    expect(r.diagnostics.siteAlive).toBe(false);
    expect(r.discoveredFeedUrl).toBeUndefined();
  });

  it.each([404, 410])("recommends deletion when root returns %i", async (status) => {
    const { fn } = makeFetch({
      "https://ex.com": { status },
    });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("recommend_deletion");
    expect(r.siteCheck).toBe(`http_${status}`);
    expect(r.diagnostics.rootStatus).toBe(status);
  });

  it.each([
    ["timeout", timeoutError],
    ["network_error", fetchError("ECONNRESET")],
    ["network_error", fetchError("CERT_HAS_EXPIRED")],
  ])("asks for manual review, not deletion, when the root fetch fails with %s", async (siteCheck, fail) => {
    const { fn, calls } = makeFetch({ "https://ex.com": fail });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
    expect(r.siteCheck).toBe(siteCheck);
    expect(calls).toHaveLength(1);
  });

  // Bot protection answers these to server IPs while the site works in a browser.
  it.each([503, 500, 429, 451, 430])("asks for manual review, not deletion, when root returns %i", async (status) => {
    const { fn, calls } = makeFetch({
      "https://ex.com": { status, body: "<html><title>Just a moment...</title></html>" },
    });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
    expect(r.siteCheck).toBe(`http_${status}`);
    expect(r.diagnostics.siteAlive).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it.each([401, 403])("still probes for a feed when root returns %i", async (status) => {
    const { fn } = makeFetch({
      "https://ex.com": { status },
      "https://ex.com/collections/all.atom": {
        GET: { status: 200, body: COFFEE_ATOM, headers: { "content-type": "application/atom+xml" } },
        HEAD: { status: 200, headers: { "content-type": "application/atom+xml" } },
      },
    });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("recommend_add");
    expect(r.discoveredFeedUrl).toBe("https://ex.com/collections/all.atom");
    expect(r.siteCheck).toBe(`http_${status}`);
  });

  it("keeps the 401 reason when the probe finds no feed", async () => {
    const { fn } = makeFetch({ "https://ex.com": { status: 401 } });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
    expect(r.siteCheck).toBe("http_401");
  });

  // The followed fetch fails on the redirect target; the home page itself answers.
  it.each([
    ["redirect_target_failed", 301, "ENOTFOUND"],
    ["redirect_target_failed", 302, "ECONNREFUSED"],
    ["network_error", 200, "ECONNREFUSED"],
  ])("asks for manual review (%s) when the home page answers %i without following redirects", async (siteCheck, status, code) => {
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.redirect !== "manual") fetchError(code)();
      return { ok: false, status, url: "https://ex.com", headers: { get: () => "https://moved.example/" }, text: async () => "" };
    }) as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
    expect(r.siteCheck).toBe(siteCheck);
  });

  it("asks for manual review, not deletion, when root redirects to another domain", async () => {
    const { fn } = makeFetch({
      "https://ex.com": { status: 200, body: "<html></html>", finalUrl: "https://parked.com/" },
    });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
    expect(r.siteCheck).toBe("redirected_offsite");
    expect(r.diagnostics.rootFinalHost).toBe("parked.com");
  });

  it("does not count a 404 on another domain as dead", async () => {
    const { fn } = makeFetch({
      "https://ex.com": { status: 404, finalUrl: "https://newname.com/" },
    });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
    expect(r.siteCheck).toBe("redirected_offsite");
  });

  it("treats www redirect as same domain (still alive)", async () => {
    // Root alive but no feed routes → should fall through to manual_review
    const { fn } = makeFetch({
      "https://ex.com": {
        status: 200,
        body: "<html></html>",
        finalUrl: "https://www.ex.com/",
      },
    });
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
    expect(r.siteCheck).toBe("ok");
    expect(r.diagnostics.siteAlive).toBe(true);
  });
});

describe("triageFailedFeed — step 2 (feed reconstruction)", () => {
  it("finds a feed via /collections/all.atom (static path)", async () => {
    const routes: Record<string, RouteEntry> = {
      "https://ex.com": { status: 200, body: "<html></html>" },
      // HEAD returns xml content-type so probe proceeds to GET
      "https://ex.com/collections/all.atom": {
        status: 200,
        body: COFFEE_ATOM,
        headers: { "content-type": "application/atom+xml; charset=utf-8" },
      },
    };
    const { fn } = makeFetch(routes);
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("recommend_add");
    expect(r.discoveredFeedUrl).toBe("https://ex.com/collections/all.atom");
    expect(r.discoveredWebsite).toBe("https://ex.com");
  });

  it("finds a feed via an anchor keyword crawl (/shop → /shop.rss)", async () => {
    // No static path works except /shop (discovered from the anchor). Return
    // 404 for the static paths before /shop so we fall through to the anchor.
    const rootHtml = `
      <html><body>
        <nav>
          <a href="/about">About</a>
          <a href="/shop">Shop</a>
          <a href="https://other.com/products">Offsite</a>
        </nav>
      </body></html>`;
    const routes: Record<string, RouteEntry> = {
      "https://ex.com": { status: 200, body: rootHtml },
      "https://ex.com/shop.rss": {
        status: 200,
        body: COFFEE_RSS,
        headers: { "content-type": "application/rss+xml" },
      },
    };
    const { fn, calls } = makeFetch(routes);
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("recommend_add");
    expect(r.discoveredFeedUrl).toBe("https://ex.com/shop.rss");

    // Confirm the offsite anchor was filtered out.
    const fetched = calls.map((c) => c.url);
    expect(fetched.every((u) => !u.startsWith("https://other.com"))).toBe(true);
  });

  it("rejects a candidate with wrong content-type even if body is XML", async () => {
    const routes: Record<string, RouteEntry> = {
      "https://ex.com": { status: 200, body: "<html></html>" },
      // Serves XML body as text/html → should be rejected
      "https://ex.com/collections/all.atom": {
        status: 200,
        body: COFFEE_ATOM,
        headers: { "content-type": "text/html" },
      },
    };
    const { fn } = makeFetch(routes);
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
  });

  it("rejects a feed with zero entries", async () => {
    const routes: Record<string, RouteEntry> = {
      "https://ex.com": { status: 200, body: "<html></html>" },
      "https://ex.com/collections/all.atom": {
        status: 200,
        body: EMPTY_FEED,
        headers: { "content-type": "application/atom+xml" },
      },
    };
    const { fn } = makeFetch(routes);
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
  });

  it("returns manual_review when alive but no probes succeed", async () => {
    const routes: Record<string, RouteEntry> = {
      "https://ex.com": { status: 200, body: "<html></html>" },
    };
    const { fn } = makeFetch(routes);
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("manual_review");
    expect(r.diagnostics.siteAlive).toBe(true);
    expect(r.diagnostics.feedUrlsProbed.length).toBeGreaterThan(0);
  });

  it("short-circuits on first successful candidate", async () => {
    const routes: Record<string, RouteEntry> = {
      "https://ex.com": { status: 200, body: "<html></html>" },
      "https://ex.com/collections/all.atom": {
        status: 200,
        body: COFFEE_ATOM,
        headers: { "content-type": "application/atom+xml" },
      },
      "https://ex.com/collections/coffee.atom": {
        status: 200,
        body: COFFEE_ATOM,
        headers: { "content-type": "application/atom+xml" },
      },
    };
    const { fn, calls } = makeFetch(routes);
    globalThis.fetch = fn as unknown as typeof fetch;

    await triageFailedFeed(src());

    // Should not have probed /collections/coffee.atom because
    // /collections/all.atom already returned a valid feed.
    const coffeeAtomCalls = calls.filter(
      (c) => c.url === "https://ex.com/collections/coffee.atom",
    );
    expect(coffeeAtomCalls.length).toBe(0);
  });
});

describe("triageFailedFeed — repair-loop guards", () => {
  it("finds a Squarespace feed via /shop?format=rss", async () => {
    const routes: Record<string, RouteEntry> = {
      "https://ex.com": { status: 200, body: "<html></html>" },
      "https://ex.com/shop?format=rss": {
        status: 200,
        body: COFFEE_RSS,
        headers: { "content-type": "application/rss+xml; charset=UTF-8" },
      },
    };
    const { fn } = makeFetch(routes);
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src());
    expect(r.status).toBe("recommend_add");
    expect(r.discoveredFeedUrl).toBe("https://ex.com/shop?format=rss");
  });

  it("never offers the source's own URL as its replacement", async () => {
    const own = "https://ex.com/collections/all.atom";
    const routes: Record<string, RouteEntry> = {
      "https://ex.com": { status: 200, body: "<html></html>" },
      [own]: { status: 200, body: COFFEE_ATOM, headers: { "content-type": "application/atom+xml" } },
    };
    const { fn, calls } = makeFetch(routes);
    globalThis.fetch = fn as unknown as typeof fetch;

    const r = await triageFailedFeed(src({ url: own }));
    expect(r.status).toBe("manual_review");
    expect(calls.some((c) => c.url === own)).toBe(false);
  });

  it("returns incomplete when shouldStop turns true between probes", async () => {
    const { fn } = makeFetch({ "https://ex.com": { status: 200, body: "<html></html>" } });
    globalThis.fetch = fn as unknown as typeof fetch;

    let probes = 0;
    const r = await triageFailedFeed(src(), () => probes++ >= 2);
    expect(r.status).toBe("incomplete");
    expect(r.diagnostics.feedUrlsProbed).toHaveLength(2);
    expect(r.discoveredFeedUrl).toBeUndefined();
  });
});

describe("buildFeedUrls", () => {
  it("appends path suffixes and sets the Squarespace format parameter", () => {
    expect(buildFeedUrls("https://ex.com/shop/")).toEqual([
      "https://ex.com/shop.atom",
      "https://ex.com/shop?format=rss",
      "https://ex.com/shop.rss",
      "https://ex.com/shop/feed",
      "https://ex.com/shop/rss",
      "https://ex.com/shop/atom",
    ]);
  });

  it("adds format=rss to an existing query instead of a second '?'", () => {
    expect(buildFeedUrls("https://ex.com/shop?page=2")).toContain("https://ex.com/shop?page=2&format=rss");
  });
});

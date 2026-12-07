import { describe, it, expect, vi, afterEach } from "vitest";
import { discoverFeedFromStoreUrl } from "../feedDiscovery";
import { FEED_TIMEOUT_MS } from "../constants";

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Kenya AA</title></entry></feed>`;
const STORE = "https://store.example";

function response(body: string, status = 200): Response {
  return { ok: status < 400, status, text: async () => body } as Response;
}

// Answers each URL from the map; any other URL gets a 404.
function serve(pages: Record<string, string>) {
  globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
    const body = pages[String(url)];
    if (body === undefined) return response("", 404);
    return response(body);
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("discoverFeedFromStoreUrl", () => {
  it("finds the feed linked from the home page", async () => {
    serve({
      [STORE]: `<link rel="alternate" type="application/atom+xml" href="/collections/all.atom">`,
      [`${STORE}/collections/all.atom`]: ATOM,
    });
    const found = await discoverFeedFromStoreUrl(`${STORE}/?ref=ad#top`);
    expect(found).toMatchObject({ ok: true, website: STORE, feedUrl: `${STORE}/collections/all.atom`, method: "html-autodiscovery" });
  });

  it("takes the earliest common path that works", async () => {
    serve({ [`${STORE}/atom.xml`]: ATOM, [`${STORE}/products.atom`]: ATOM });
    const found = await discoverFeedFromStoreUrl(STORE);
    expect(found).toMatchObject({ ok: true, feedUrl: `${STORE}/atom.xml`, method: "common-path" });
  });

  it("tries at most 10 feed links from the home page", async () => {
    const links = Array.from({ length: 25 }, (_, i) => `<link type="application/rss+xml" href="/f${i}.xml">`).join("");
    serve({ [STORE]: links });
    const found = await discoverFeedFromStoreUrl(STORE);
    expect(found.ok).toBe(false);
    const fetched = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url));
    expect(fetched.filter((url) => /\/f\d+\.xml$/.test(url))).toHaveLength(10);
  });

  it("scans only the start of a huge home page for feed links", async () => {
    const hostile = "<link ".repeat(200_000);
    serve({ [STORE]: hostile + `<link type="application/rss+xml" href="/late.xml">`, [`${STORE}/late.xml`]: ATOM });
    const started = Date.now();
    const found = await discoverFeedFromStoreUrl(STORE);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(found.ok).toBe(false);
  });

  // The home page and the common paths each take one timeout; the linked feeds
  // step is skipped because the home page never arrives.
  it("gives up on a site that never answers after two timeouts", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    let settled = false;
    const pending = discoverFeedFromStoreUrl(STORE).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(FEED_TIMEOUT_MS);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(FEED_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({ ok: false, website: STORE });
  });
});

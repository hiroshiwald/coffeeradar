import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../db", () => ({
  listCoffeesToCheck: vi.fn(),
  saveAvailability: vi.fn(async () => {}),
}));

import {
  checkAvailability, groupByHost, judgePageStatus, judgeShopifyProduct, runAvailabilityChecks, shopifyProductJsonUrl,
} from "../availability";
import { listCoffeesToCheck, saveAvailability } from "../db";

// Answers by URL; a missing URL throws like a refused connection.
function mockFetch(answers: Record<string, { status: number; body?: string }>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const answer = answers[String(input)];
    if (!answer) throw new TypeError("fetch failed");
    return new Response(answer.body ?? "", { status: answer.status });
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}

const LINK = "https://shop.example/products/kenya-aa";
const JSON_URL = "https://shop.example/products/kenya-aa.js";
const product = (available: boolean, tags: string[]) => JSON.stringify({ available, tags, title: "Kenya AA" });

beforeEach(() => {
  vi.mocked(saveAvailability).mockClear();
});

describe("shopifyProductJsonUrl", () => {
  it.each([
    [LINK, JSON_URL],
    ["https://shop.example/products/kenya-aa/?variant=1#top", JSON_URL],
    ["https://shop.example/collections/coffee/products/kenya-aa", "https://shop.example/collections/coffee/products/kenya-aa.js"],
  ])("maps %s to %s", (link, expected) => {
    expect(shopifyProductJsonUrl(link)).toBe(expected);
  });

  it.each(["https://shop.example/product/kenya-aa/", "https://shop.example/products/", "#", "not a url"])(
    "gives null for %s", (link) => {
      expect(shopifyProductJsonUrl(link)).toBeNull();
    },
  );
});

describe("judgeShopifyProduct", () => {
  it("is available when a variant can be bought and no tag retires it", () => {
    expect(judgeShopifyProduct({ available: true, tags: ["Kenya", "Washed"] })).toBe("available");
  });

  it("is unavailable when no variant can be bought", () => {
    expect(judgeShopifyProduct({ available: false, tags: [] })).toBe("unavailable");
  });

  it("is unavailable when tagged archived, though Shopify says available (ILSE Coffee)", () => {
    expect(judgeShopifyProduct({ available: true, tags: ["archived"] })).toBe("unavailable");
  });

  it.each([null, "text", { tags: [] }, { available: "yes", tags: [] }, { available: true }, { available: true, tags: [1] }])(
    "is unknown for a body without Shopify's shape: %j", (body) => {
      expect(judgeShopifyProduct(body)).toBe("unknown");
    },
  );
});

describe("judgePageStatus", () => {
  it.each([[404, "unavailable"], [410, "unavailable"], [200, "available"], [403, "unknown"], [429, "unknown"], [503, "unknown"]])(
    "%i is %s", (status, expected) => {
      expect(judgePageStatus(status)).toBe(expected);
    },
  );
});

describe("checkAvailability", () => {
  it("uses the product JSON when the store answers it", async () => {
    const fetchSpy = mockFetch({ [JSON_URL]: { status: 200, body: product(true, ["archived"]) } });
    expect(await checkAvailability(LINK)).toBe("unavailable");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("falls back to the page when the JSON is missing, and a 404 page is gone", async () => {
    mockFetch({ [JSON_URL]: { status: 404 }, [LINK]: { status: 404 } });
    expect(await checkAvailability(LINK)).toBe("unavailable");
  });

  it("does not count a missing JSON as gone when the page loads (not a Shopify store)", async () => {
    mockFetch({ [JSON_URL]: { status: 404 }, [LINK]: { status: 200, body: "<html></html>" } });
    expect(await checkAvailability(LINK)).toBe("available");
  });

  it("falls back to the page when the JSON address answers with HTML", async () => {
    mockFetch({ [JSON_URL]: { status: 200, body: "<html>Just a moment</html>" }, [LINK]: { status: 503 } });
    expect(await checkAvailability(LINK)).toBe("unknown");
  });

  it("falls back to the page when the JSON is not a Shopify product", async () => {
    mockFetch({ [JSON_URL]: { status: 200, body: JSON.stringify({ id: 1 }) }, [LINK]: { status: 404 } });
    expect(await checkAvailability(LINK)).toBe("unavailable");
  });

  // A sold-out or archived Shopify page still loads, so after a failed JSON
  // request the page would wrongly show a hidden coffee again.
  it.each([
    ["503", { [JSON_URL]: { status: 503 } }],
    ["429", { [JSON_URL]: { status: 429 } }],
    ["unreachable", {}],
  ])("is unknown and skips the page when the JSON request fails (%s)", async (_case, jsonAnswer) => {
    const fetchSpy = mockFetch({ ...jsonAnswer, [LINK]: { status: 200, body: "<html>Sold out</html>" } });
    expect(await checkAvailability(LINK)).toBe("unknown");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("checks only the page for a link that is not a Shopify product", async () => {
    const link = "https://wp.example/product/kenya-aa/";
    const fetchSpy = mockFetch({ [link]: { status: 410 } });
    expect(await checkAvailability(link)).toBe("unavailable");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("is unknown when the store cannot be reached", async () => {
    mockFetch({});
    expect(await checkAvailability(LINK)).toBe("unknown");
  });
});

describe("groupByHost", () => {
  it("groups coffees by store and keeps the check order", () => {
    const a1 = { id: "a1", link: "https://a.example/products/1" };
    const b1 = { id: "b1", link: "https://b.example/products/1" };
    const a2 = { id: "a2", link: "https://a.example/products/2" };
    const bad = { id: "bad", link: "http://" };
    expect(groupByHost([a1, b1, a2, bad])).toEqual([[a1, a2], [b1], [bad]]);
  });
});

describe("runAvailabilityChecks", () => {
  it("sends one request at a time to each store", async () => {
    vi.mocked(listCoffeesToCheck).mockResolvedValue(
      ["a", "b", "c"].map((id) => ({ id, link: `https://shop.example/products/${id}` })),
    );
    let inFlight = 0;
    let most = 0;
    globalThis.fetch = vi.fn(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return new Response(product(true, []), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await runAvailabilityChecks(() => 0, 1000)).toEqual({ checked: 3, unavailable: 0 });
    expect(most).toBe(1);
  });

  it("stops a store at its first check with no answer and goes on with other stores", async () => {
    vi.mocked(listCoffeesToCheck).mockResolvedValue([
      { id: "a", link: "https://busy.example/products/a" },
      { id: "b", link: "https://busy.example/products/b" },
      { id: "c", link: "https://shop.example/products/c" },
    ]);
    const fetchSpy = mockFetch({
      "https://busy.example/products/a.js": { status: 429 },
      "https://busy.example/products/b.js": { status: 200, body: product(false, []) },
      "https://shop.example/products/c.js": { status: 200, body: product(false, []) },
    });
    expect(await runAvailabilityChecks(() => 0, 1000)).toEqual({ checked: 2, unavailable: 1 });
    expect(fetchSpy).not.toHaveBeenCalledWith("https://busy.example/products/b.js", expect.anything());
    expect(vi.mocked(saveAvailability).mock.calls[0][0]).toEqual(
      expect.arrayContaining([{ id: "a", availability: "unknown" }, { id: "c", availability: "unavailable" }]),
    );
  });

  it("checks every coffee, saves every result and counts the unavailable", async () => {
    vi.mocked(listCoffeesToCheck).mockResolvedValue([
      { id: "a", link: "https://shop.example/products/a" },
      { id: "b", link: "https://shop.example/products/b" },
    ]);
    mockFetch({
      "https://shop.example/products/a.js": { status: 200, body: product(true, []) },
      "https://shop.example/products/b.js": { status: 200, body: product(false, []) },
    });
    const summary = await runAvailabilityChecks(() => 0, 1000);
    expect(summary).toEqual({ checked: 2, unavailable: 1 });
    expect(vi.mocked(saveAvailability).mock.calls[0][0]).toEqual(
      expect.arrayContaining([{ id: "a", availability: "available" }, { id: "b", availability: "unavailable" }]),
    );
  });

  it("stops inside a store when the deadline passes", async () => {
    vi.mocked(listCoffeesToCheck).mockResolvedValue([
      { id: "a", link: "https://shop.example/products/a" },
      { id: "b", link: "https://shop.example/products/b" },
    ]);
    let clock = 0;
    globalThis.fetch = vi.fn(async () => {
      clock = 2000;
      return new Response(product(true, []), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await runAvailabilityChecks(() => clock, 1000)).toEqual({ checked: 1, unavailable: 0 });
  });

  it("starts no check after the deadline", async () => {
    vi.mocked(listCoffeesToCheck).mockResolvedValue([{ id: "a", link: "https://shop.example/products/a" }]);
    const fetchSpy = mockFetch({});
    const summary = await runAvailabilityChecks(() => 2000, 1000);
    expect(summary).toEqual({ checked: 0, unavailable: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(saveAvailability).toHaveBeenCalledWith([]);
  });
});

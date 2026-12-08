import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../db", () => ({
  listCoffeesToCheck: vi.fn(),
  saveAvailability: vi.fn(async () => {}),
}));

import {
  checkAvailability, judgePageStatus, judgeShopifyProduct, runAvailabilityChecks, shopifyProductJsonUrl,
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

describe("runAvailabilityChecks", () => {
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

  it("starts no check after the deadline", async () => {
    vi.mocked(listCoffeesToCheck).mockResolvedValue([{ id: "a", link: "https://shop.example/products/a" }]);
    const fetchSpy = mockFetch({});
    const summary = await runAvailabilityChecks(() => 2000, 1000);
    expect(summary).toEqual({ checked: 0, unavailable: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(saveAvailability).toHaveBeenCalledWith([]);
  });
});

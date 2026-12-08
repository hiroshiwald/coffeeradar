import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchBody = vi.hoisted(() => vi.fn());
vi.mock("../feedValidator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../feedValidator")>()),
  fetchBody,
}));

import { previewFeed, PREVIEW_LIMIT } from "../feedPreview";

const FEED = "https://roaster.example/collections/all.atom";

function entry(title: string, published: string, productType = "Coffee"): string {
  return `<entry>
    <id>${title}</id>
    ${published ? `<published>${published}</published>` : ""}
    <link rel="alternate" type="text/html" href="https://roaster.example/products/${encodeURIComponent(title)}"/>
    <title>${title}</title>
    <s:type>${productType}</s:type>
    <summary type="html">Price $22.00</summary>
  </entry>`;
}

function atom(entries: string[]): string {
  return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:s="http://jadedpixel.com/-/spec/shopify">${entries.join("")}</feed>`;
}

beforeEach(() => {
  fetchBody.mockReset();
});

describe("previewFeed", () => {
  it("lists the newest coffees first, leaves out merchandise, and counts every coffee", async () => {
    const days = [3, 9, 1, 7, 5, 2];
    const coffees = days.map((d) => entry(`Coffee ${d}`, `2026-12-0${d}T00:00:00Z`));
    const body = atom([...coffees, entry("No Date Lot", ""), entry("Logo Mug", "2026-12-09T12:00:00Z", "Merchandise")]);
    fetchBody.mockResolvedValue({ ok: true, status: 200, body });

    const result = await previewFeed(FEED);
    expect(result).toEqual({
      ok: true,
      preview: {
        total: 7,
        items: ["Coffee 9", "Coffee 7", "Coffee 5", "Coffee 3", "Coffee 2"].map((coffee) => ({
          coffee, date: `2026-12-0${coffee.slice(-1)}T00:00:00.000Z`, price: "$22.00",
        })),
      },
    });
    expect(PREVIEW_LIMIT).toBe(5);
  });

  it("puts a coffee with no date after the dated ones", async () => {
    fetchBody.mockResolvedValue({ ok: true, status: 200, body: atom([entry("No Date Lot", ""), entry("Kenya", "2026-12-01T00:00:00Z")]) });
    const result = await previewFeed(FEED);
    expect(result.ok && result.preview.items.map((i) => i.coffee)).toEqual(["Kenya", "No Date Lot"]);
  });

  it("says when the feed did not answer", async () => {
    fetchBody.mockResolvedValue(null);
    expect(await previewFeed(FEED)).toEqual({
      ok: false, error: "The feed did not answer within 5 seconds, or the connection failed.",
    });
  });

  it("says which error status the feed answered with", async () => {
    fetchBody.mockResolvedValue({ ok: false, status: 404, body: "" });
    expect(await previewFeed(FEED)).toEqual({ ok: false, error: "The feed answered with an error (HTTP 404)." });
  });

  it.each([
    ["a web page", "<!DOCTYPE html><html><body>Opening soon</body></html>"],
    ["an empty body", ""],
  ])("says when the address returns %s instead of a feed", async (_name, body) => {
    fetchBody.mockResolvedValue({ ok: true, status: 200, body });
    expect(await previewFeed(FEED)).toEqual({
      ok: false, error: "This address did not return a feed. It may have moved or closed.",
    });
  });

  it("returns an empty preview for a feed with no coffees", async () => {
    fetchBody.mockResolvedValue({ ok: true, status: 200, body: atom([]) });
    expect(await previewFeed(FEED)).toEqual({ ok: true, preview: { total: 0, items: [] } });
  });
});

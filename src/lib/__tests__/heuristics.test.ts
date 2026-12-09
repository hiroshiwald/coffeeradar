import { describe, it, expect } from "vitest";
import { detectType, detectProcess, extractNotes, extractPrice, hasRetiredTag, isMerchandise } from "../heuristics";

describe("detectType", () => {
  it("detects blend", () => {
    expect(detectType("Morning Blend")).toBe("Blend");
  });

  it("detects single origin by keyword", () => {
    expect(detectType("Single Origin Ethiopia")).toBe("Single Origin");
  });

  it("detects single origin by country name", () => {
    expect(detectType("Ethiopia Yirgacheffe")).toBe("Single Origin");
    expect(detectType("Colombia Huila")).toBe("Single Origin");
    expect(detectType("Kenya Nyeri AA")).toBe("Single Origin");
  });

  it("detects single origin by region name", () => {
    expect(detectType("Guji Natural")).toBe("Single Origin");
    expect(detectType("Huehuetenango Lot 5")).toBe("Single Origin");
  });

  it("is case insensitive", () => {
    expect(detectType("BLEND OF THE WEEK")).toBe("Blend");
    expect(detectType("ETHIOPIA WASHED")).toBe("Single Origin");
  });

  it("returns Unknown when no match", () => {
    expect(detectType("Mysterious Coffee")).toBe("Unknown");
    expect(detectType("")).toBe("Unknown");
  });

  it("blend takes priority over origin", () => {
    expect(detectType("Ethiopia Colombia Blend")).toBe("Blend");
  });
});

describe("detectProcess", () => {
  it("detects washed", () => {
    expect(detectProcess("Fully washed process")).toBe("Washed");
    expect(detectProcess("Washed")).toBe("Washed");
  });

  it("detects natural", () => {
    expect(detectProcess("Natural process")).toBe("Natural");
  });

  it("detects honey variants", () => {
    expect(detectProcess("Yellow Honey")).toBe("Yellow Honey");
    expect(detectProcess("Red Honey")).toBe("Red Honey");
    expect(detectProcess("Black Honey")).toBe("Black Honey");
    expect(detectProcess("Honey process")).toBe("Honey");
    expect(detectProcess("Honey")).toBe("Honey");
  });

  it("detects anaerobic variants", () => {
    expect(detectProcess("Anaerobic Natural")).toBe("Anaerobic Natural");
    expect(detectProcess("Anaerobic Fermentation")).toBe("Anaerobic");
  });

  it("detects co-ferment", () => {
    expect(detectProcess("Co-ferment")).toBe("Co-Ferment");
    expect(detectProcess("Carbonic Maceration")).toBe("Co-Ferment");
  });

  it("detects wet hulled", () => {
    expect(detectProcess("Wet-hull process")).toBe("Wet Hulled");
    expect(detectProcess("wet hull")).toBe("Wet Hulled");
  });

  it("returns empty string when no match", () => {
    expect(detectProcess("Some random text")).toBe("");
    expect(detectProcess("")).toBe("");
  });

  it("respects priority order (anaerobic natural before natural)", () => {
    expect(detectProcess("anaerobic natural")).toBe("Anaerobic Natural");
  });
});

describe("extractNotes", () => {
  it("extracts notes from Shopify tags", () => {
    const notes = extractNotes("", ["chocolate", "cherry", "caramel"]);
    expect(notes).toContain("Chocolate");
    expect(notes).toContain("Cherry");
    expect(notes).toContain("Caramel");
  });

  it("extracts notes from structured patterns", () => {
    const notes = extractNotes("Tasting notes: chocolate, cherry, and caramel", []);
    expect(notes).toContain("Chocolate");
    expect(notes).toContain("Cherry");
    expect(notes).toContain("Caramel");
  });

  it("extracts notes from explicit flavour pattern", () => {
    const notes = extractNotes("Flavours: chocolate and blueberry", []);
    expect(notes).toContain("Chocolate");
    expect(notes).toContain("Blueberry");
  });

  it("does not hallucinate notes from unrelated body copy", () => {
    // No "notes:", "flavours:", "taste:" etc. — the words chocolate/honey/clean
    // appear in marketing copy but should NOT be extracted as tasting notes.
    const notes = extractNotes(
      "Our clean water process and honey-colored chocolate packaging make this a special coffee.",
      []
    );
    expect(notes).toEqual([]);
  });

  it("extracts multi-word flavors inside an explicit segment", () => {
    const notes = extractNotes("Tasting notes: dark chocolate, brown sugar", []);
    expect(notes).toContain("Dark Chocolate");
    expect(notes).toContain("Brown Sugar");
  });

  it("caps results at 6 notes", () => {
    const notes = extractNotes(
      "chocolate cherry caramel blueberry strawberry raspberry blackberry lemon",
      []
    );
    expect(notes.length).toBeLessThanOrEqual(6);
  });

  it("prunes texture words when enough flavor notes exist", () => {
    const notes = extractNotes(
      "Notes: chocolate, cherry, caramel, bright, clean, complex",
      []
    );
    // Should prefer flavor notes over texture words
    expect(notes).toContain("Chocolate");
    expect(notes).toContain("Cherry");
    expect(notes).toContain("Caramel");
  });

  it("returns empty array for empty input", () => {
    expect(extractNotes("", [])).toEqual([]);
  });

  it("handles repeated calls correctly (regex lastIndex reset)", () => {
    const notes1 = extractNotes("Notes: chocolate, cherry", []);
    const notes2 = extractNotes("Notes: caramel, vanilla", []);
    expect(notes1).toContain("Chocolate");
    expect(notes2).toContain("Caramel");
  });
});

describe("extractPrice", () => {
  it("extracts currency-qualified price", () => {
    expect(extractPrice("$22.00")).toBe("$22.00");
    expect(extractPrice("Price: $18.50")).toBe("$18.50");
  });

  it("extracts prices with various currency symbols", () => {
    expect(extractPrice("£15.00")).toBe("$15.00");
    expect(extractPrice("€20.00")).toBe("$20.00");
  });

  it("extracts prices with US$/C$/A$ prefixes", () => {
    expect(extractPrice("US$25.00")).toBe("$25.00");
    expect(extractPrice("C$30.00")).toBe("$30.00");
    expect(extractPrice("A$28.00")).toBe("$28.00");
  });

  it("falls back to plain decimal", () => {
    expect(extractPrice("Price 22.50 per bag")).toBe("$22.50");
  });

  it("rejects out-of-range prices", () => {
    expect(extractPrice("$0.00")).toBe("");
    expect(extractPrice("$3000.00")).toBe("");
  });

  it("rejects low decimal fallback prices", () => {
    expect(extractPrice("Only 3.50")).toBe("");
  });

  it("handles comma-formatted numbers", () => {
    expect(extractPrice("$1,200.00")).toBe("$1200.00");
  });

  it("returns empty string when no price found", () => {
    expect(extractPrice("No price here")).toBe("");
    expect(extractPrice("")).toBe("");
  });
});

describe("isMerchandise", () => {
  it("detects merch by product type", () => {
    expect(isMerchandise("Cool Item", "apparel", [])).toBe(true);
    expect(isMerchandise("Cool Item", "merchandise", [])).toBe(true);
  });

  it("detects merch by title keyword", () => {
    expect(isMerchandise("Coffee Mug", "", [])).toBe(true);
    expect(isMerchandise("Branded Hoodie", "", [])).toBe(true);
    expect(isMerchandise("Gift Card", "", [])).toBe(true);
  });

  it("detects merch by tag", () => {
    expect(isMerchandise("Item", "equipment", ["brewing"])).toBe(true);
  });

  it("does not flag coffee as merch", () => {
    expect(isMerchandise("Ethiopia Yirgacheffe", "coffee", ["single-origin"])).toBe(false);
    expect(isMerchandise("Morning Blend", "", [])).toBe(false);
  });

  it.each(["Colombia Pink Bourbon", "House Classic", "Honduras Capucas", "Kenya Kiamugumo AB", "Blueprint Espresso"])(
    "matches whole words only: %s",
    (title) => {
      expect(isMerchandise(title, "", [])).toBe(false);
    },
  );

  it.each(["Logo Stickers", "Embroidered Patches", "Chemex Filters"])("matches plurals: %s", (title) => {
    expect(isMerchandise(title, "", [])).toBe(true);
  });

  it("adds es only after s, x, z, ch or sh", () => {
    expect(isMerchandise("Twin Pines Blend", "Coffee", [])).toBe(false);
  });

  it("does not end a word at a combining accent", () => {
    // "Piña" with the tilde as a separate character (NFD).
    expect(isMerchandise("Pin\u0303a Colada Co-Ferment", "Coffee", [])).toBe(false);
  });

  it("matches a hyphen where a word list has a space", () => {
    expect(isMerchandise("Ethiopia Filter Roast", "Single-Origin", [])).toBe(false);
  });

  it.each(["Kenya AA - Filter", "Kona Peaberry (5lb Bag)", "Cup of Excellence Lot 4", "K-Cup Brewers Pack"])(
    "keeps coffee-name words on a coffee product type: %s",
    (title) => {
      expect(isMerchandise(title, "Coffee", [])).toBe(false);
    },
  );

  it("flags coffee-name words when the product type does not name coffee", () => {
    expect(isMerchandise("Canvas Bag", "", [])).toBe(true);
    expect(isMerchandise("Hario V60 Brewer", "Goods", [])).toBe(true);
  });

  it("flags other merch words on a coffee product type", () => {
    expect(isMerchandise("Camp Mug", "Coffee", [])).toBe(true);
    expect(isMerchandise("Hario Filter Paper", "Coffee", [])).toBe(true);
  });

  it("flags an item word in the product type", () => {
    expect(isMerchandise("Bonavita", "Coffee Grinder", [])).toBe(true);
    expect(isMerchandise("Linea Mini", "Espresso Machine", [])).toBe(true);
  });

  it("does not treat mug in the product type as merch", () => {
    // One roaster types its coffees "Special Mug".
    expect(isMerchandise("Kenya AA", "Special Mug", [])).toBe(false);
  });

  it("flags a category word in a tag", () => {
    expect(isMerchandise("Logo Item", "", ["Merch"])).toBe(true);
    expect(isMerchandise("Logo Item", "", ["Brewing_Equipment"])).toBe(true);
  });

  it("ignores tags when the product type names coffee", () => {
    expect(isMerchandise("Ethiopia Guji", "Coffee", ["Merch"])).toBe(false);
  });

  it("ignores gift, brewing and accessories tags", () => {
    expect(isMerchandise("Ethiopia Guji", "", ["gifts", "brewing", "Gift Guide: Coffee", "accessories"])).toBe(false);
  });
});

describe("hasRetiredTag", () => {
  it.each([["archived"], ["Sold Out"], [" soldout "], ["Discontinued"]])("is true for %s", (tag) => {
    expect(hasRetiredTag(["Washed", tag])).toBe(true);
  });

  it("is false for tags that only contain a retired word", () => {
    expect(hasRetiredTag(["archive-blend", "sold out soon", "Washed"])).toBe(false);
  });
});

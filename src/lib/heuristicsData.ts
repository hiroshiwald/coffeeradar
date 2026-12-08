// Static vocabulary and patterns used by heuristics.ts.
// Kept in a separate module so heuristics.ts focuses on logic, not data.

export const ORIGINS: readonly string[] = [
  "ethiopia", "colombi", "kenya", "guatemala", "costa rica", "panama",
  "brazil", "rwanda", "burundi", "peru", "mexico", "honduras", "el salvador",
  "nicaragua", "bolivia", "congo", "tanzania", "uganda", "indonesia",
  "sumatra", "java", "sulawesi", "yemen", "india", "geisha", "gesha",
  "yirgacheffe", "sidamo", "guji", "huehuetenango", "antigua", "nyeri",
  "kiambu", "murang", "kirinyaga", "nariño", "huila", "cauca", "tolima",
  "cerrado", "mogiana", "tarrazu", "chiriqui", "boquete",
  "kochere", "chelchele", "worka", "bensa", "gedeb", "shakiso",
  "nayarita", "chiapas", "oaxaca", "veracruz",
  "aceh", "flores", "papua", "bali",
  "doi chang", "chiang mai", "chiang rai",
  "yunnan", "laos", "myanmar", "vietnam",
];

export const PROCESS_MAP: readonly [RegExp, string][] = [
  [/\bco[\s-]?ferment/i, "Co-Ferment"],
  [/\bcarbonic\s*maceration/i, "Co-Ferment"],
  [/\banaerobic\s*natural/i, "Anaerobic Natural"],
  [/\banaerobic/i, "Anaerobic"],
  [/\byellow\s*honey/i, "Yellow Honey"],
  [/\bred\s*honey/i, "Red Honey"],
  [/\bblack\s*honey/i, "Black Honey"],
  [/\bhoney\s*process/i, "Honey"],
  [/\bhoney/i, "Honey"],
  [/\bnatural/i, "Natural"],
  [/\bfully\s*washed/i, "Washed"],
  [/\bwashed/i, "Washed"],
  [/\bwet[\s-]?hull/i, "Wet Hulled"],
];

export const NOTE_PATTERNS: readonly RegExp[] = [
  /(?:tasting\s*)?notes?\s*(?:of|:|-)\s*([^.<\n]+)/gi,
  /flavou?rs?\s*(?:of|:|-)\s*([^.<\n]+)/gi,
  /taste\s*(?:of|:|-)\s*([^.<\n]+)/gi,
  /cupping\s*(?:notes?|score)?\s*(?:of|:|-)\s*([^.<\n]+)/gi,
  /we\s*taste\s*([^.<\n]+)/gi,
  /expect\s*([^.<\n]+)/gi,
];

export const NOTE_WORDS: ReadonlySet<string> = new Set([
  // Chocolate family
  "chocolate", "cocoa", "cacao", "milk chocolate", "dark chocolate",
  "white chocolate", "baker's chocolate", "fudge", "brownie",
  // Caramel/sugar family
  "caramel", "toffee", "butterscotch", "brown sugar", "molasses",
  "maple", "maple syrup", "honey", "vanilla", "nougat", "praline",
  "marshmallow", "cotton candy", "dulce de leche",
  // Berry family
  "berry", "blueberry", "strawberry", "raspberry", "blackberry",
  "cherry", "cranberry", "boysenberry", "mulberry", "black cherry",
  "red currant", "blackcurrant", "currant", "jam", "preserves",
  // Citrus family
  "citrus", "lemon", "lime", "orange", "grapefruit", "tangerine",
  "mandarin", "clementine", "yuzu", "blood orange", "lemonade",
  "marmalade", "zest",
  // Stone fruit
  "peach", "apricot", "plum", "nectarine", "stone fruit",
  // Tropical fruit
  "mango", "papaya", "pineapple", "tropical", "passion fruit",
  "guava", "lychee", "melon", "watermelon", "banana", "coconut",
  "jackfruit", "starfruit", "dragon fruit",
  // Pome fruit
  "apple", "pear", "grape", "green apple", "red apple",
  // Dried fruit
  "fig", "date", "raisin", "prune", "dried fruit", "red fruit",
  // Floral
  "floral", "jasmine", "rose", "lavender", "hibiscus", "bergamot",
  "chamomile", "elderflower", "orange blossom", "honeysuckle",
  "violet", "lilac", "geranium",
  // Nutty
  "nutty", "almond", "hazelnut", "walnut", "peanut", "pecan",
  "cashew", "macadamia", "pistachio", "roasted nuts",
  // Spice
  "spice", "cinnamon", "clove", "cardamom", "ginger", "black pepper",
  "white pepper", "allspice", "nutmeg", "star anise", "anise",
  // Earthy/woody
  "cedar", "tobacco", "leather", "earthy", "woody", "oak",
  "sandalwood", "pine", "smoky",
  // Tea/herbal
  "black tea", "green tea", "earl grey", "oolong", "herbal",
  "mint", "eucalyptus", "sage", "thyme", "rosemary",
  // Wine/fermented
  "wine", "winey", "whiskey", "rum", "brandy", "port",
  "red wine", "white wine", "champagne", "sparkling",
  // Texture/mouthfeel
  "candied", "syrupy", "silky", "creamy", "juicy", "buttery",
  "velvety", "round", "smooth", "crisp", "tea-like",
  // Character
  "bright", "clean", "complex", "balanced", "sweet", "tangy",
  "tart", "vibrant", "delicate", "rich", "bold", "mellow",
  "refined", "elegant", "funky", "wild",
  // Other
  "tomato", "tamarind", "cola", "root beer",
  "sugarcane", "milk", "cream", "yogurt",
]);

// Words that describe texture/character rather than flavor.
// Used to demote them when we already have enough flavor notes.
export const TEXTURE_NOTE_WORDS: ReadonlySet<string> = new Set([
  "Bright", "Clean", "Complex", "Balanced", "Sweet", "Juicy",
  "Silky", "Creamy", "Syrupy", "Buttery", "Round", "Smooth",
  "Crisp", "Vibrant", "Delicate", "Rich", "Bold", "Mellow",
  "Refined", "Elegant", "Tangy", "Tart", "Tea-Like", "Velvety",
  "Candied", "Funky", "Wild",
]);

// The merch word lists below match whole words, ignoring case. A plural "s" or
// "es" also matches: "pin" matches "Pins" but not "Pink Bourbon".

// Title words that mark merchandise, whatever the product type says.
export const MERCH_KEYWORDS: readonly string[] = [
  "sweatshirt", "hoodie", "shirt", "tee", "tank top",
  "sticker", "decal", "patch", "pin",
  "mug", "tumbler", "thermos", "flask", "bottle",
  "beanie", "hat", "cap", "snapback", "tote", "backpack",
  "subscription", "workshop", "cupping",
  "grinder", "kettle", "dripper", "filter paper", "scale",
  "candle", "soap", "poster", "print", "book", "zine",
  "chocolate bar", "syrup", "oat milk",
];

// Title words that mark merchandise only when the product type does not name
// coffee: coffees are also called "Filter Roast", "5lb Bag", "Cup of Excellence".
export const COFFEE_NAME_MERCH_KEYWORDS: readonly string[] = [
  "bag", "pouch", "cup", "class", "brewer", "filter",
];

// Category words that mark merchandise in a tag. Stores tag coffees "gift",
// "brewing" and "accessories", so those words count only in a title or type.
export const MERCH_TAG_WORDS: readonly string[] = [
  "merch", "merchandise", "apparel", "clothing", "equipment", "gear", "drinkware",
];

// Category words that mark merchandise in a title or product type.
export const MERCH_PRODUCT_TYPES: readonly string[] = [
  ...MERCH_TAG_WORDS, "accessories", "gift", "brewing",
];

// Product-type words for one merch item. Not "mug": one roaster types its
// coffees "Special Mug".
export const MERCH_TYPE_ITEMS: readonly string[] = [
  "machine", "grinder", "tool", "scale", "maker", "tumbler", "kettle",
  "dripper", "brewer", "filter paper", "filters",
];

// Product-type words that name coffee.
export const COFFEE_TYPE_WORDS: readonly string[] = [
  "coffee", "bean", "espresso", "filter", "blend", "single origin",
  "decaf", "roast", "instant", "drip",
];

// Shopify tags a roaster puts on a product it no longer sells, matched whole and
// ignoring case. ILSE Coffee tags its coffee archive "archived", and its store
// still reports those products as available.
export const RETIRED_TAGS: ReadonlySet<string> = new Set([
  "archived", "archive", "sold out", "sold-out", "soldout", "discontinued",
]);

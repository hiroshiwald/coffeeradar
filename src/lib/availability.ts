import { Availability, AvailabilityResult } from "./types";
import { hasRetiredTag } from "./heuristics";
import { fetchBody } from "./feedValidator";
import { listCoffeesToCheck, saveAvailability } from "./db";
import { AVAILABILITY_CONCURRENCY } from "./constants";

// Shopify's product JSON for a /products/<handle> link, or null for any other
// link. The query and fragment are dropped.
export function shopifyProductJsonUrl(link: string): string | null {
  if (!URL.canParse(link)) return null;
  const url = new URL(link);
  const path = url.pathname.replace(/\/$/, "");
  if (!/\/products\/[^/]+$/.test(path)) return null;
  return `${url.origin}${path}.js`;
}

// Unavailable when no variant can be bought or the roaster tagged the product
// as retired. Unknown when the body does not have Shopify's shape.
export function judgeShopifyProduct(body: unknown): Availability {
  if (typeof body !== "object" || body === null) return "unknown";
  const { available, tags } = body as { available?: unknown; tags?: unknown };
  if (typeof available !== "boolean") return "unknown";
  if (!Array.isArray(tags) || !tags.every((t) => typeof t === "string")) return "unknown";
  if (!available) return "unavailable";
  if (hasRetiredTag(tags)) return "unavailable";
  return "available";
}

// Any platform: a product page that answers 404 or 410 is gone.
export function judgePageStatus(status: number): Availability {
  if (status === 404 || status === 410) return "unavailable";
  if (status >= 200 && status < 300) return "available";
  return "unknown";
}

async function checkShopifyJson(link: string): Promise<Availability> {
  const jsonUrl = shopifyProductJsonUrl(link);
  if (jsonUrl === null) return "unknown";
  const res = await fetchBody(jsonUrl);
  if (res === null || !res.ok) return "unknown";
  try {
    return judgeShopifyProduct(JSON.parse(res.body));
  } catch {
    // Not JSON: the store is not Shopify, or a challenge page answered.
    return "unknown";
  }
}

// Shopify's product JSON first, because it shows sold-out and retired products
// whose pages still load. When it gives no answer, the page's own status.
export async function checkAvailability(link: string): Promise<Availability> {
  const fromJson = await checkShopifyJson(link);
  if (fromJson !== "unknown") return fromJson;
  const page = await fetchBody(link);
  if (page === null) return "unknown";
  return judgePageStatus(page.status);
}

export interface AvailabilitySummary {
  checked: number;
  unavailable: number;
}

// Checks coffees in COFFEES_TO_CHECK_SQL order until the deadline. No check
// starts after it, and one already running ends within FEED_TIMEOUT_MS.
export async function runAvailabilityChecks(now: () => number, deadline: number): Promise<AvailabilitySummary> {
  const coffees = await listCoffeesToCheck();
  const results: AvailabilityResult[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < coffees.length && now() <= deadline) {
      const coffee = coffees[next++];
      results.push({ id: coffee.id, availability: await checkAvailability(coffee.link) });
    }
  }
  await Promise.all(Array.from({ length: AVAILABILITY_CONCURRENCY }, () => worker()));
  await saveAvailability(results);
  const unavailable = results.filter((r) => r.availability === "unavailable").length;
  return { checked: results.length, unavailable };
}

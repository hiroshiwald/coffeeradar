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

// "no_json" when the store answers without Shopify product JSON (404, or a body
// of another kind): it is not Shopify, or the product is gone, so the page
// decides. A failed request (timeout, network error, 429, 5xx) is "unknown":
// a sold-out Shopify page still loads, so its page would wrongly say available.
async function checkShopifyJson(jsonUrl: string): Promise<Availability | "no_json"> {
  const res = await fetchBody(jsonUrl);
  if (res === null) return "unknown";
  if (res.status === 404) return "no_json";
  if (!res.ok) return "unknown";
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    // Not JSON: the store is not Shopify.
    return "no_json";
  }
  const verdict = judgeShopifyProduct(body);
  if (verdict === "unknown") return "no_json";
  return verdict;
}

// Shopify's product JSON first, because it shows sold-out and retired products
// whose pages still load. When the store has no such JSON, the page's status.
export async function checkAvailability(link: string): Promise<Availability> {
  const jsonUrl = shopifyProductJsonUrl(link);
  if (jsonUrl !== null) {
    const fromJson = await checkShopifyJson(jsonUrl);
    if (fromJson !== "no_json") return fromJson;
  }
  const page = await fetchBody(link);
  if (page === null) return "unknown";
  return judgePageStatus(page.status);
}

export interface AvailabilitySummary {
  checked: number;
  unavailable: number;
}

type CoffeeLink = { id: string; link: string };

// Coffees grouped by store host. Each group keeps the check order, and groups
// come in the order of their first coffee.
export function groupByHost(coffees: CoffeeLink[]): CoffeeLink[][] {
  const groups = new Map<string, CoffeeLink[]>();
  for (const coffee of coffees) {
    let host = coffee.link;
    if (URL.canParse(coffee.link)) host = new URL(coffee.link).host;
    const group = groups.get(host);
    if (group === undefined) groups.set(host, [coffee]);
    else group.push(coffee);
  }
  return [...groups.values()];
}

// One store's coffees, one request at a time, so a burst cannot trip the
// store's rate limit (see the 2026-05-12 revert in DEVLOG.md). Stops at the
// deadline and at the first check with no answer: the store is down or is
// limiting requests. Coffees not checked keep their place for the next run.
async function checkStore(coffees: CoffeeLink[], now: () => number, deadline: number): Promise<AvailabilityResult[]> {
  const results: AvailabilityResult[] = [];
  for (const coffee of coffees) {
    if (now() > deadline) break;
    const availability = await checkAvailability(coffee.link);
    results.push({ id: coffee.id, availability });
    if (availability === "unknown") break;
  }
  return results;
}

// Checks coffees in COFFEES_TO_CHECK_SQL order, AVAILABILITY_CONCURRENCY stores
// at a time, until the deadline. No check starts after it; one already running
// ends within two FEED_TIMEOUT_MS (the JSON, then the page).
export async function runAvailabilityChecks(now: () => number, deadline: number): Promise<AvailabilitySummary> {
  const stores = groupByHost(await listCoffeesToCheck());
  const results: AvailabilityResult[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < stores.length && now() <= deadline) {
      const store = stores[next++];
      results.push(...(await checkStore(store, now, deadline)));
    }
  }
  await Promise.all(Array.from({ length: AVAILABILITY_CONCURRENCY }, () => worker()));
  await saveAvailability(results);
  const unavailable = results.filter((r) => r.availability === "unavailable").length;
  return { checked: results.length, unavailable };
}

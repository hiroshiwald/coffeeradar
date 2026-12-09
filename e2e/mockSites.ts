// Fake roaster sites. Three share one local server, told apart by host:
// - fresh   (127.0.0.2): a working Shopify feed with two recent coffees and one
//   the roaster tagged "archived", which must never be stored.
// - moved   (127.0.0.3): the listed feed is gone (404); the shop still works and
//   serves a feed at /collections/all.atom, which triage probes first.
// - blocked (127.0.0.5): bot protection; every request gets 503 and a
//   challenge page. The site is up, so it must never count as dead.
// - dead    (127.0.0.4:2): nothing listens, so connections are refused. Port 2 is
//   below the range the system hands out for port 0 and is not on fetch's
//   blocked-port list, so no other test server can take it.
// The fresh and moved shops answer product requests like Shopify: /products/<slug>.js
// gives JSON with "available", and /products/<slug> gives the page. Product
// "removed" is gone (404 on both); "sold-out-lot" is still listed but not for sale.
import http from "node:http";
import type { AddressInfo } from "node:net";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface MockSites {
  port: number;
  fresh: { name: string; website: string; feed: string };
  moved: { name: string; website: string; feed: string; replacementFeed: string };
  dead: { name: string; website: string; feed: string };
  blocked: { name: string; website: string; feed: string };
  close: () => Promise<void>;
}

export const FRESH_COFFEES = ["Kenya Kiambu AA", "Colombia Huila Pink Bourbon"];
export const MOVED_COFFEE = "Ethiopia Guji Natural";
export const RETIRED_COFFEE = "Burundi Archived Lot";

function atomEntry(origin: string, title: string, daysAgo: number, now: number, tag: string): string {
  const published = new Date(now - daysAgo * DAY_MS).toISOString();
  const slug = title.toLowerCase().replace(/\s+/g, "-");
  return `<entry>
    <id>${origin}/products/${slug}</id>
    <published>${published}</published>
    <updated>${published}</updated>
    <link rel="alternate" type="text/html" href="${origin}/products/${slug}"/>
    <title>${title}</title>
    <s:type>Whole Bean Coffee</s:type>
    <s:tag>${tag}</s:tag>
    <summary type="html"><![CDATA[<p>Tasting Notes: blackcurrant, honey, jasmine. Process: Washed.</p>]]></summary>
    <s:variant><s:price currency="USD">22.00</s:price></s:variant>
  </entry>`;
}

function atomFeed(origin: string, entries: Array<[string, number, string]>): string {
  const now = Date.now();
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xml:lang="en" xmlns="http://www.w3.org/2005/Atom" xmlns:s="http://jadedpixel.com/-/spec/shopify">
  <id>${origin}/collections/all.atom</id>
  <title>Mock Roaster</title>
  <updated>${new Date(now).toISOString()}</updated>
  ${entries.map(([title, daysAgo, tag]) => atomEntry(origin, title, daysAgo, now, tag)).join("\n")}
</feed>`;
}

const ATOM_HEADERS = { "Content-Type": "application/atom+xml; charset=utf-8" };
const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8" };
const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" };
const NOT_FOUND = { status: 404, headers: HTML_HEADERS, body: "not found" };
const CHALLENGE_PAGE = "<html><head><title>Just a moment...</title></head><body>Checking your browser.</body></html>";

type Reply = { status: number; headers: Record<string, string>; body: string };

function productReply(path: string): Reply | null {
  const match = /^\/products\/([^/]+?)(\.js)?$/.exec(path);
  if (match === null) return null;
  const [, slug, json] = match;
  if (slug === "removed") return NOT_FOUND;
  if (json === undefined) return { status: 200, headers: HTML_HEADERS, body: `<html><body>${slug}</body></html>` };
  const product = { available: slug !== "sold-out-lot", tags: ["Coffee"] };
  return { status: 200, headers: JSON_HEADERS, body: JSON.stringify(product) };
}

function route(host: string, path: string, origin: string): Reply {
  const ip = host.split(":")[0];
  if (ip === "127.0.0.5") return { status: 503, headers: HTML_HEADERS, body: CHALLENGE_PAGE };
  if (ip === "127.0.0.2" && path === "/collections/all.atom") {
    const entries: Array<[string, number, string]> = [[FRESH_COFFEES[0], 2, "Coffee"], [RETIRED_COFFEE, 3, "archived"], [FRESH_COFFEES[1], 4, "Coffee"]];
    return { status: 200, headers: ATOM_HEADERS, body: atomFeed(origin, entries) };
  }
  if (ip === "127.0.0.3" && path === "/collections/all.atom") {
    return { status: 200, headers: ATOM_HEADERS, body: atomFeed(origin, [[MOVED_COFFEE, 1, "Coffee"]]) };
  }
  const product = productReply(path);
  if (product !== null && (ip === "127.0.0.2" || ip === "127.0.0.3")) return product;
  if (path === "/") return { status: 200, headers: HTML_HEADERS, body: `<html><body><a href="/collections/all">Shop all coffees</a></body></html>` };
  return NOT_FOUND;
}

const DEAD_SITE = "http://127.0.0.4:2";

export async function startMockSites(): Promise<MockSites> {
  const server = http.createServer((req, res) => {
    const host = req.headers.host ?? "";
    const path = new URL(req.url ?? "/", `http://${host}`).pathname;
    const { status, headers, body } = route(host, path, `http://${host}`);
    res.writeHead(status, headers);
    res.end(req.method === "HEAD" ? undefined : body);
  });
  // 0.0.0.0 so 127.0.0.2-5 reach it; each address is a separate "site".
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  const port = (server.address() as AddressInfo).port;
  const site = (ip: string) => `http://${ip}:${port}`;
  return {
    port,
    fresh: { name: "Fresh Roaster", website: site("127.0.0.2"), feed: `${site("127.0.0.2")}/collections/all.atom` },
    moved: {
      name: "Moved Roaster",
      website: site("127.0.0.3"),
      feed: `${site("127.0.0.3")}/collections/coffee.atom`,
      replacementFeed: `${site("127.0.0.3")}/collections/all.atom`,
    },
    dead: { name: "Dead Roaster", website: DEAD_SITE, feed: `${DEAD_SITE}/collections/all.atom` },
    blocked: { name: "Blocked Roaster", website: site("127.0.0.5"), feed: `${site("127.0.0.5")}/collections/all.atom` },
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

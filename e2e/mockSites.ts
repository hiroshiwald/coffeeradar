// Fake roaster sites. Three share one local server, told apart by host:
// - fresh   (127.0.0.2): a working Shopify feed with two recent coffees.
// - moved   (127.0.0.3): the listed feed is gone (404); the shop still works and
//   serves a feed at /collections/all.atom, which triage probes first.
// - blocked (127.0.0.5): bot protection; every request gets 503 and a
//   challenge page. The site is up, so it must never count as dead.
// - dead    (127.0.0.4): a port where nothing listens, so connections are refused.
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

function atomEntry(origin: string, title: string, daysAgo: number, now: number): string {
  const published = new Date(now - daysAgo * DAY_MS).toISOString();
  const slug = title.toLowerCase().replace(/\s+/g, "-");
  return `<entry>
    <id>${origin}/products/${slug}</id>
    <published>${published}</published>
    <updated>${published}</updated>
    <link rel="alternate" type="text/html" href="${origin}/products/${slug}"/>
    <title>${title}</title>
    <s:type>Whole Bean Coffee</s:type>
    <summary type="html"><![CDATA[<p>Tasting Notes: blackcurrant, honey, jasmine. Process: Washed.</p>]]></summary>
    <s:variant><s:price currency="USD">22.00</s:price></s:variant>
  </entry>`;
}

function atomFeed(origin: string, entries: Array<[string, number]>): string {
  const now = Date.now();
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xml:lang="en" xmlns="http://www.w3.org/2005/Atom" xmlns:s="http://jadedpixel.com/-/spec/shopify">
  <id>${origin}/collections/all.atom</id>
  <title>Mock Roaster</title>
  <updated>${new Date(now).toISOString()}</updated>
  ${entries.map(([title, daysAgo]) => atomEntry(origin, title, daysAgo, now)).join("\n")}
</feed>`;
}

const ATOM_HEADERS = { "Content-Type": "application/atom+xml; charset=utf-8" };
const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8" };
const CHALLENGE_PAGE = "<html><head><title>Just a moment...</title></head><body>Checking your browser.</body></html>";

function route(host: string, path: string, origin: string): { status: number; headers: Record<string, string>; body: string } {
  const ip = host.split(":")[0];
  if (ip === "127.0.0.5") return { status: 503, headers: HTML_HEADERS, body: CHALLENGE_PAGE };
  if (ip === "127.0.0.2" && path === "/collections/all.atom") {
    return { status: 200, headers: ATOM_HEADERS, body: atomFeed(origin, [[FRESH_COFFEES[0], 2], [FRESH_COFFEES[1], 4]]) };
  }
  if (ip === "127.0.0.3" && path === "/collections/all.atom") {
    return { status: 200, headers: ATOM_HEADERS, body: atomFeed(origin, [[MOVED_COFFEE, 1]]) };
  }
  if (path === "/") return { status: 200, headers: HTML_HEADERS, body: `<html><body><a href="/collections/all">Shop all coffees</a></body></html>` };
  return { status: 404, headers: HTML_HEADERS, body: "not found" };
}

// A port that was free a moment ago; nothing listens on it afterwards.
async function closedPort(host: string): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, host, resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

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
  const deadSite = `http://127.0.0.4:${await closedPort("127.0.0.4")}`;
  return {
    port,
    fresh: { name: "Fresh Roaster", website: site("127.0.0.2"), feed: `${site("127.0.0.2")}/collections/all.atom` },
    moved: {
      name: "Moved Roaster",
      website: site("127.0.0.3"),
      feed: `${site("127.0.0.3")}/collections/coffee.atom`,
      replacementFeed: `${site("127.0.0.3")}/collections/all.atom`,
    },
    dead: { name: "Dead Roaster", website: deadSite, feed: `${deadSite}/collections/all.atom` },
    blocked: { name: "Blocked Roaster", website: site("127.0.0.5"), feed: `${site("127.0.0.5")}/collections/all.atom` },
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

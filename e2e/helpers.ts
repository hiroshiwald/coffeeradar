import { createRequire } from "node:module";
import { createClient, type Client } from "@libsql/client/web";
import { inject } from "vitest";
import { CRON_SECRET, OWNER } from "./setup";

export const appUrl = inject("appUrl");
export const sites = inject("sites");

let dbClient: Client | null = null;

// Direct database access for seeding and for checking what the app stored.
export function db(): Client {
  if (!dbClient) dbClient = createClient({ url: inject("dbUrl"), authToken: "e2e-unused" });
  return dbClient;
}

export function basicAuth(username = OWNER.username, password = OWNER.password): Record<string, string> {
  return { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` };
}

export async function getJson(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${appUrl}${path}`, { headers, redirect: "manual" });
  const text = await res.text();
  return { status: res.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
}

// An owner action on /api/admin/sources, as the owner page sends it.
export async function postOwnerAction(body: Record<string, string>): Promise<{ status: number; body: any }> {
  const res = await fetch(`${appUrl}/api/admin/sources`, {
    method: "POST",
    headers: { ...basicAuth(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

export async function runCron(): Promise<any> {
  const res = await getJson("/api/cron", { Authorization: `Bearer ${CRON_SECRET}` });
  if (res.status !== 200) throw new Error(`/api/cron returned ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function runTriage(): Promise<any> {
  const res = await getJson("/api/cron/triage", { Authorization: `Bearer ${CRON_SECRET}` });
  if (res.status !== 200) throw new Error(`/api/cron/triage returned ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

// A visitor session cookie, from the real login endpoint.
export async function sessionCookie(): Promise<string> {
  const res = await fetch(`${appUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(OWNER),
  });
  const cookie = res.headers.get("set-cookie");
  if (res.status !== 200 || !cookie) throw new Error(`login failed with ${res.status}`);
  return cookie.split(";")[0];
}

// The app seeds about 300 real roasters on first use. Replace them with the
// mock sites so no test depends on the internet.
export async function useOnlyMockSources(): Promise<void> {
  const init = await getJson("/api/admin/sources", basicAuth());
  if (init.status !== 200) throw new Error(`could not initialise the database: ${init.status}`);
  const rows = [sites.fresh, sites.moved, sites.dead, sites.blocked].map((s) => ({
    sql: "INSERT INTO feed_sources (name, url, website, enabled) VALUES (?, ?, ?, 1)",
    args: [s.name, s.feed, s.website],
  }));
  await db().batch([{ sql: "DELETE FROM feed_sources", args: [] }, ...rows]);
}

// Turns the test database's outage switch on or off (e2e/hrana-server.mjs).
export async function setDatabaseOutage(on: boolean): Promise<void> {
  const res = await fetch(`${inject("dbUrl")}/outage/${on ? "on" : "off"}`, { method: "POST" });
  if (res.status !== 200) throw new Error(`outage switch returned ${res.status}`);
}

export async function sourceByName(name: string): Promise<{ url: string; enabled: boolean } | undefined> {
  const res = await getJson("/api/admin/sources", basicAuth());
  return res.body.sources.find((s: { name: string }) => s.name === name);
}

export async function failureCount(url: string): Promise<{ reason: string | null; count: number } | null> {
  const result = await db().execute({ sql: "SELECT fail_reason, fail_count FROM feed_results WHERE url = ?", args: [url] });
  if (result.rows.length === 0) return null;
  return { reason: result.rows[0].fail_reason as string | null, count: Number(result.rows[0].fail_count) };
}

// Playwright comes with this environment (global install with its own Chromium),
// so it is loaded at run time instead of being a project dependency.
export function chromium(): any {
  return createRequire(import.meta.url)("playwright").chromium;
}

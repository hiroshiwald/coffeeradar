// Starts everything the end-to-end tests run against, and stops it after:
// a local libSQL HTTP server on a fresh SQLite file, three mock roaster sites,
// and the production build (`next start`). Run `npm run build` first.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, openSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { startMockSites, type MockSites } from "./mockSites";

export const OWNER = { username: "e2e-owner", password: "e2e-owner-password" };
export const CRON_SECRET = "e2e-cron-secret";

declare module "vitest" {
  export interface ProvidedContext {
    appUrl: string;
    dbUrl: string;
    sites: Omit<MockSites, "close">;
  }
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function waitForUrl(url: string, child: ChildProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`process for ${url} exited with code ${child.exitCode}`);
    const ok = await fetch(url).then((r) => r.status < 500, () => false);
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timed out waiting for ${url}`);
}

function startProcess(command: string, args: string[], env: NodeJS.ProcessEnv, logFile: string): ChildProcess {
  const out = openSync(logFile, "a");
  return spawn(command, args, { env, stdio: ["ignore", out, out] });
}

// The app's own environment: no proxy (all hosts are local) and no inherited secrets.
function appEnv(dbUrl: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "production",
    TURSO_DATABASE_URL: dbUrl,
    TURSO_AUTH_TOKEN: "e2e-unused",
    OWNER_USERNAME: OWNER.username,
    OWNER_PASSWORD: OWNER.password,
    SESSION_SECRET: "e2e-session-secret-at-least-32-characters-long",
    CRON_SECRET,
  };
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const workDir = mkdtempSync(path.join(os.tmpdir(), "coffeeradar-e2e-"));
  const [dbPort, appPort] = [await freePort(), await freePort()];
  const dbUrl = `http://127.0.0.1:${dbPort}`;
  const appUrl = `http://127.0.0.1:${appPort}`;

  const sites = await startMockSites();
  const children: ChildProcess[] = [];
  const stop = async (): Promise<void> => {
    for (const child of children) child.kill("SIGTERM");
    await sites.close();
  };
  // A failed start stops what did start, so no server outlives the run.
  try {
    const db = startProcess(process.execPath, ["--no-warnings", "e2e/hrana-server.mjs", path.join(workDir, "app.sqlite"), String(dbPort)],
      process.env, path.join(workDir, "hrana.log"));
    children.push(db);
    const app = startProcess("node_modules/.bin/next", ["start", "-p", String(appPort), "-H", "127.0.0.1"],
      appEnv(dbUrl), path.join(workDir, "next.log"));
    children.push(app);
    console.log(`[e2e] logs and database in ${workDir}`);
    await waitForUrl(`${dbUrl}/health`, db, 10_000);
    await waitForUrl(`${appUrl}/login`, app, 60_000);
  } catch (err) {
    await stop();
    throw err;
  }

  const { close: _close, ...siteInfo } = sites;
  project.provide("appUrl", appUrl);
  project.provide("dbUrl", dbUrl);
  project.provide("sites", siteInfo);
  return stop;
}

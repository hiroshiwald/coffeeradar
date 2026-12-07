import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync } from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

const repoRoot = path.resolve(__dirname, "../../..");

function request(pathname: string, basic?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (basic) headers.authorization = `Basic ${Buffer.from(basic).toString("base64")}`;
  return new NextRequest(new URL(pathname, "http://localhost:3000"), { headers });
}

// NextResponse.next() marks a pass-through with this header.
function passedThrough(res: Response): boolean {
  return res.headers.get("x-middleware-next") === "1";
}

// The owner area depended on a root-level middleware.ts that Next.js never
// loaded, because the app lives in src/app. Keep the file where it runs.
describe("middleware file location", () => {
  it("lives in src/, where Next.js loads it", () => {
    expect(existsSync(path.join(repoRoot, "src/middleware.ts"))).toBe(true);
  });

  it("has no root-level copy that Next.js would ignore", () => {
    expect(existsSync(path.join(repoRoot, "middleware.ts"))).toBe(false);
  });
});

describe("middleware owner area", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("OWNER_USERNAME", "owner");
    vi.stubEnv("OWNER_PASSWORD", "secret");
    vi.stubEnv("SESSION_SECRET", "test-secret-key");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["/owner/feeds", "/api/admin/sources", "/api/admin/site-auth", "/api/admin/refresh"])(
    "returns 401 with a Basic challenge for %s without credentials",
    async (pathname) => {
      const res = await middleware(request(pathname));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("Basic");
    },
  );

  it("returns 401 for a wrong password", async () => {
    const res = await middleware(request("/api/admin/sources", "owner:wrong"));
    expect(res.status).toBe(401);
  });

  it("passes the owner credentials through", async () => {
    const res = await middleware(request("/api/admin/sources", "owner:secret"));
    expect(passedThrough(res)).toBe(true);
  });

  describe("owner writes from another site", () => {
    function ownerPost(headers: Record<string, string>): NextRequest {
      const auth = `Basic ${Buffer.from("owner:secret").toString("base64")}`;
      return new NextRequest(new URL("/api/admin/site-auth", "http://localhost:3000"), {
        method: "POST",
        headers: { authorization: auth, host: "localhost:3000", ...headers },
      });
    }

    it.each<Record<string, string>>([
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "https://attacker.example" },
      { origin: "null" },
    ])("refuses a POST with %j", async (headers) => {
      expect((await middleware(ownerPost(headers))).status).toBe(403);
    });

    it.each<Record<string, string>>([
      { "sec-fetch-site": "same-origin" },
      { origin: "http://localhost:3000" },
      {},
    ])("passes a POST with %j", async (headers) => {
      expect(passedThrough(await middleware(ownerPost(headers)))).toBe(true);
    });

    it("still answers 401, not 403, without credentials", async () => {
      const req = new NextRequest(new URL("/api/admin/site-auth", "http://localhost:3000"), {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      });
      expect((await middleware(req)).status).toBe(401);
    });
  });

  it("returns 503 when owner credentials are not configured", async () => {
    vi.stubEnv("OWNER_USERNAME", "");
    const res = await middleware(request("/owner/feeds", "owner:secret"));
    expect(res.status).toBe(503);
  });

  it("lets cron and login routes through without credentials", async () => {
    for (const pathname of ["/api/cron", "/api/cron/triage", "/api/auth/login", "/login"]) {
      expect(passedThrough(await middleware(request(pathname)))).toBe(true);
    }
  });

  it("redirects a visitor with no session to /login", async () => {
    const res = await middleware(request("/roasters"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login?redirect=%2Froasters");
  });
});

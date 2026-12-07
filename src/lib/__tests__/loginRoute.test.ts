import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  hasTurso: vi.fn(),
  ensureDbInit: vi.fn(),
  dbGetSiteUserByUsername: vi.fn(),
  createSessionCookie: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  hasTurso: mocks.hasTurso,
  ensureDbInit: mocks.ensureDbInit,
  dbGetSiteUserByUsername: mocks.dbGetSiteUserByUsername,
  dbGetSiteUsers: vi.fn(),
  dbAddSiteUser: vi.fn(),
  dbRemoveSiteUser: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ createSessionCookie: mocks.createSessionCookie }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { POST } = await import("../../app/api/auth/login/route");

function login(username: string, password: string): NextRequest {
  return new NextRequest("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("OWNER_USERNAME", "owner");
  vi.stubEnv("OWNER_PASSWORD", "owner-pass");
  mocks.hasTurso.mockReturnValue(true);
  mocks.createSessionCookie.mockResolvedValue("session=abc; Path=/");
  // The database is down.
  mocks.ensureDbInit.mockRejectedValue(new Error("fetch failed"));
  mocks.dbGetSiteUserByUsername.mockRejectedValue(new Error("fetch failed"));
});

describe("POST /api/auth/login with the database down", () => {
  it("signs in the owner without the database", async () => {
    const res = await POST(login("owner", "owner-pass"));
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("session=abc");
    expect(mocks.ensureDbInit).not.toHaveBeenCalled();
  });

  it("answers a site user with a JSON 503", async () => {
    const res = await POST(login("visitor", "visitor-pass"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Sign-in is not available right now. Try again in a few minutes." });
  });

  it("checks a wrong owner password against the database", async () => {
    const res = await POST(login("owner", "wrong"));
    expect(res.status).toBe(503);
    expect(mocks.ensureDbInit).toHaveBeenCalled();
  });
});

describe("POST /api/auth/login with the database up", () => {
  it("rejects an unknown user with 401", async () => {
    mocks.ensureDbInit.mockResolvedValue(undefined);
    mocks.dbGetSiteUserByUsername.mockResolvedValue(null);
    const res = await POST(login("nobody", "x"));
    expect(res.status).toBe(401);
  });
});

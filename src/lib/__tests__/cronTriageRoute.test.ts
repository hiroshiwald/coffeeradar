import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const runRepair = vi.hoisted(() => vi.fn());
vi.mock("@/lib/feedRepair", () => ({ runRepair, AUTO_REPLACE_MIN_FAILURES: 3, REPAIR_BUDGET_MS: 35_000 }));

import { GET } from "@/app/api/cron/triage/route";

function request(auth?: string): NextRequest {
  const headers = auth ? { authorization: auth } : undefined;
  return new NextRequest("http://localhost/api/cron/triage", { headers });
}

describe("GET /api/cron/triage", () => {
  beforeEach(() => {
    runRepair.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses to run without CRON_SECRET", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await GET(request("Bearer anything"));
    expect(res.status).toBe(503);
    expect(runRepair).not.toHaveBeenCalled();
  });

  it("rejects a wrong bearer token", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    const res = await GET(request("Bearer wrong"));
    expect(res.status).toBe(401);
    expect(runRepair).not.toHaveBeenCalled();
  });

  it("runs automatic repair with the cron threshold", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    runRepair.mockResolvedValue({ total: 2, outcomes: [], notYetChecked: 0 });
    const res = await GET(request("Bearer s3cret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, total: 2, outcomes: [], notYetChecked: 0 });
    expect(runRepair).toHaveBeenCalledWith(expect.objectContaining({ autoApply: true, minFailures: 3 }));
    const opts = runRepair.mock.calls[0][0];
    expect(opts.deadline - opts.now()).toBeGreaterThan(30_000);
  });

  it("returns 500 when the run fails", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    runRepair.mockRejectedValue(new Error("db down"));
    const res = await GET(request("Bearer s3cret"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "db down" });
  });
});

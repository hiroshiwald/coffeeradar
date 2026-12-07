import { NextRequest, NextResponse } from "next/server";
import { AUTO_REPLACE_MIN_FAILURES, REPAIR_BUDGET_MS, runRepair } from "@/lib/feedRepair";
import { logger } from "@/lib/logger";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

// Daily automatic repair. It changes the feed list, so unlike /api/cron it
// refuses to run without CRON_SECRET.
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const deadline = Date.now() + REPAIR_BUDGET_MS;
  try {
    const run = await runRepair({
      autoApply: true,
      minFailures: AUTO_REPLACE_MIN_FAILURES,
      shouldStop: () => Date.now() > deadline,
    });
    return NextResponse.json({ ok: true, ...run });
  } catch (err) {
    logger.error("[cron/triage] repair failed", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Unknown error" },
      { status: 500 },
    );
  }
}

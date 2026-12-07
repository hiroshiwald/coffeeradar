import { NextResponse } from "next/server";
import { runRefresh } from "@/lib/refresh";
import { logger } from "@/lib/logger";

// Owner-only: src/middleware.ts guards every /api/admin path with Basic Auth.
// The owner's Run cron button calls this route because the browser cannot
// send CRON_SECRET, which /api/cron requires when it is set.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    return NextResponse.json(await runRefresh());
  } catch (err) {
    logger.error("[admin/refresh] refresh failed", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Unknown error" },
      { status: 500 },
    );
  }
}

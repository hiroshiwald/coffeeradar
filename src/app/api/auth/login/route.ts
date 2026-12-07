import { NextRequest, NextResponse } from "next/server";
import { validateSiteUser } from "@/lib/siteAuthStore";
import { createSessionCookie } from "@/lib/session";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid or missing JSON body" }, { status: 400 });
  }
  const { username, password } = body;

  if (typeof username !== "string" || !username.trim() || typeof password !== "string" || !password.trim()) {
    return NextResponse.json({ error: "Username and password must be non-empty strings." }, { status: 400 });
  }

  let valid: boolean;
  try {
    valid = await validateSiteUser(username, password);
  } catch (err) {
    logger.error("[auth/login] could not check the user", err);
    return NextResponse.json({ error: "Sign-in is not available right now. Try again in a few minutes." }, { status: 503 });
  }
  if (!valid) {
    return NextResponse.json({ error: "Invalid credentials." }, { status: 401 });
  }

  const cookie = await createSessionCookie(username);
  return new NextResponse(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": cookie,
    },
  });
}

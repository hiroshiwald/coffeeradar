import { NextRequest, NextResponse } from "next/server";
import { validateSessionCookie, getSessionCookieName } from "@/lib/session";

function unauthorizedResponse(): NextResponse {
  return new NextResponse("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Owner Area"' },
  });
}

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    // "null" (sandboxed frames) and other unparseable origins match no host.
    return null;
  }
}

// A browser resends cached Basic credentials on any request to this site, even
// a form posted from another site. So a write must come from our own pages.
// Requests with neither header (curl, scripts) are not from a browser form.
function isCrossSiteWrite(req: NextRequest): boolean {
  if (req.method === "GET" || req.method === "HEAD") return false;
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite !== null) return fetchSite !== "same-origin";
  const origin = req.headers.get("origin");
  if (origin === null) return false;
  return originHost(origin) !== req.headers.get("host");
}

function handleBasicAuth(req: NextRequest): NextResponse {
  const expectedUser = process.env.OWNER_USERNAME;
  const expectedPass = process.env.OWNER_PASSWORD;

  if (!expectedUser || !expectedPass) {
    return new NextResponse("Owner credentials are not configured.", { status: 503 });
  }

  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Basic ")) return unauthorizedResponse();

  const base64 = auth.slice(6);
  const decoded = atob(base64);
  const separator = decoded.indexOf(":");
  if (separator < 0) return unauthorizedResponse();

  const username = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);

  if (username !== expectedUser || password !== expectedPass) {
    return unauthorizedResponse();
  }

  if (isCrossSiteWrite(req)) {
    return new NextResponse("Cross-site request refused.", { status: 403 });
  }

  return NextResponse.next();
}

// CLAUDE.md 50-line exception: Auth middleware handles 5 route classes as a
// single concern. The catch block intentionally duplicates redirect-vs-401
// logic for fail-closed defense-in-depth. Splitting would scatter tightly
// coupled route classification without reducing actual complexity.
export async function middleware(req: NextRequest): Promise<NextResponse> {
  try {
    const { pathname } = req.nextUrl;

    // Owner/admin routes: existing Basic Auth (unchanged)
    if (pathname.startsWith("/owner") || pathname.startsWith("/api/admin")) {
      return handleBasicAuth(req);
    }

    // Login page: always accessible
    if (pathname === "/login") {
      return NextResponse.next();
    }

    // Auth API routes: always accessible (login/logout endpoints)
    if (pathname.startsWith("/api/auth")) {
      return NextResponse.next();
    }

    // Cron endpoint: uses its own Bearer token auth
    if (pathname.startsWith("/api/cron")) {
      return NextResponse.next();
    }

    // Public routes: protection is ON when OWNER_PASSWORD is set,
    // unless explicitly disabled via SITE_PROTECTION_ENABLED=false
    const protectionEnabled =
      !!process.env.OWNER_PASSWORD &&
      process.env.SITE_PROTECTION_ENABLED !== "false";
    if (!protectionEnabled) {
      return NextResponse.next();
    }

    // Protection is on: validate session cookie
    const sessionCookie = req.cookies.get(getSessionCookieName())?.value;
    if (sessionCookie) {
      const { valid } = await validateSessionCookie(sessionCookie);
      if (valid) return NextResponse.next();
    }

    // No valid session: redirect pages, 401 for API
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  } catch {
    // Fail-closed: any unexpected error denies access
    const { pathname } = req.nextUrl;
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  }
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};

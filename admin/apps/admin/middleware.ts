import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/** Public origin behind nginx; req.url is localhost:3003 in standalone. */
function publicOrigin(req: NextRequest): string {
  const fromEnv = process.env.NEXT_PUBLIC_ADMIN_URL?.replace(/\/$/, "");
  if (fromEnv) return fromEnv;

  const proto =
    (req.headers.get("x-forwarded-proto") ?? "https").split(",")[0]?.trim() ||
    "https";
  const host =
    (
      req.headers.get("x-forwarded-host") ??
      req.headers.get("host") ??
      "admin.nairacloud.xyz"
    )
      .split(",")[0]
      ?.trim() || "admin.nairacloud.xyz";

  return `${proto}://${host}`;
}

function redirectTo(path: string, req: NextRequest) {
  return NextResponse.redirect(new URL(path, publicOrigin(req)));
}

const API_URL = (() => {
  const configured = process.env.NEXT_PUBLIC_API_URL || process.env.API_URL || "";
  const base = /^https?:\/\//.test(configured) ? configured : "http://localhost:3000";
  return base.replace(/\/+$/, "");
})();

/** Where non-admin sessions are sent: the customer portal. */
const CUSTOMER_PORTAL = (() => {
  const raw = process.env.NEXT_PUBLIC_WEB_URL?.trim() || "https://www.nairacloud.xyz";
  try {
    const url = new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`);
    url.pathname = "/dashboard";
    url.search = "";
    url.hash = "";
    return url;
  } catch {
    return new URL("https://www.nairacloud.xyz/dashboard");
  }
})();

const ACCESS_COOKIE = process.env.COOKIE_ACCESS || "nc_access";
const REFRESH_COOKIE = process.env.COOKIE_REFRESH || "nc_refresh";
const CSRF_COOKIE = process.env.COOKIE_CSRF || "nc_csrf";
const AUTH_COOKIES = Array.from(new Set([ACCESS_COOKIE, REFRESH_COOKIE, CSRF_COOKIE]));

const SESSION_CHECK_TIMEOUT_MS = 5_000;

type SessionCheck =
  | { kind: "admin" }
  | { kind: "not-admin" }
  | { kind: "unauthenticated" }
  | { kind: "unavailable" };

/** Verify the session server-side. Cookie presence alone is not authorization;
 *  /v1/auth/me accepts a live access token or an unrevoked refresh token and
 *  returns the account role. */
async function checkAdminSession(req: NextRequest): Promise<SessionCheck> {
  const cookie = req.headers.get("cookie");
  if (!cookie) return { kind: "unauthenticated" };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SESSION_CHECK_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_URL}/v1/auth/me`, {
      headers: { cookie, accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) return { kind: "unauthenticated" };
    if (!res.ok) return { kind: "unavailable" };

    const body = (await res.json().catch(() => null)) as
      | { success?: boolean; data?: { role?: string } | null }
      | null;
    if (!body || body.success !== true || !body.data) return { kind: "unavailable" };
    return body.data.role === "ADMIN" ? { kind: "admin" } : { kind: "not-admin" };
  } catch {
    return { kind: "unavailable" };
  } finally {
    clearTimeout(timeout);
  }
}

function cookieDomains(req: NextRequest): Array<string | undefined> {
  const hostname = req.nextUrl.hostname.toLowerCase();
  const domains = new Set<string | undefined>([undefined]);

  const configured = process.env.COOKIE_DOMAIN?.trim().replace(/^\./, "");
  if (configured) domains.add(configured);

  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":");
  if (hostname && hostname !== "localhost" && !isIp) {
    domains.add(hostname);
    const labels = hostname.split(".");
    if (labels.length >= 3) domains.add(labels.slice(-2).join("."));
  }
  return [...domains];
}

/** Expire the shared auth cookies (host-only and Domain=.nairacloud.xyz) so a
 *  dead session cannot bounce between the admin app and the login page. */
function expireAuthCookies(req: NextRequest, res: NextResponse) {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const secure =
    req.nextUrl.protocol === "https:" || forwardedProto === "https" ? "; Secure" : "";
  for (const name of AUTH_COOKIES) {
    for (const domain of cookieDomains(req)) {
      const domainAttr = domain ? `; Domain=${domain}` : "";
      res.headers.append(
        "set-cookie",
        `${name}=; Path=/${domainAttr}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure}`,
      );
    }
  }
  return res;
}

/** Dev-only UI preview bypass. Enable with NC_DEV_BYPASS=1 or DEV_BYPASS=1 (never in production). */
const DEV_BYPASS =
  process.env.NODE_ENV !== "production" &&
  (process.env.NC_DEV_BYPASS ?? process.env.DEV_BYPASS) === "1";

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Static assets + Sentry tunnel (withSentryConfig tunnelRoute).
  if (pathname.startsWith("/_next") || pathname.includes(".") || pathname === "/monitoring") {
    return NextResponse.next();
  }

  // The login page is always reachable. Redirecting it based on cookie presence
  // traps stale sessions in a loop and blocks non-admins from switching accounts.
  if (pathname === "/login") {
    return NextResponse.next();
  }

  if (DEV_BYPASS) return NextResponse.next();

  const hasAuthCookie = Boolean(
    req.cookies.get(ACCESS_COOKIE)?.value || req.cookies.get(REFRESH_COOKIE)?.value,
  );
  if (!hasAuthCookie) {
    return redirectTo("/login", req);
  }

  const session = await checkAdminSession(req);

  if (session.kind === "admin") {
    return NextResponse.next();
  }

  // Authenticated but not an admin: send them away from the control plane.
  if (session.kind === "not-admin") {
    return NextResponse.redirect(CUSTOMER_PORTAL);
  }

  if (session.kind === "unauthenticated") {
    return expireAuthCookies(req, redirectTo("/login", req));
  }

  // API unavailable: fail closed, but never loop on the login page.
  return redirectTo("/login?error=unavailable", req);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };

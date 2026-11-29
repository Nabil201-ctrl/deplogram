import { ConfigService } from '@nestjs/config';
import { CookieOptions, Response } from 'express';

export function cookieBase(config: ConfigService): CookieOptions {
  const sameSite = config.get<'lax' | 'strict' | 'none'>('COOKIE_SAMESITE', 'none');
  const domain = config.get<string>('COOKIE_DOMAIN') || undefined;
  return {
    httpOnly: true,
    secure: config.get<boolean>('COOKIE_SECURE') === true || sameSite === 'none',
    sameSite,
    domain: domain || undefined,
    path: '/',
  };
}

/** Parse a jsonwebtoken-style duration ('15m', '7d', '3600', '500ms') to ms. */
function parseTtlMs(value: string | undefined, fallbackMs: number): number {
  if (!value) return fallbackMs;
  const m = /^(\d+)\s*(ms|s|m|h|d)?$/.exec(value.trim());
  if (!m) return fallbackMs;
  const n = Number(m[1]);
  switch (m[2] ?? 's') {
    case 'ms':
      return n;
    case 's':
      return n * 1000;
    case 'm':
      return n * 60_000;
    case 'h':
      return n * 3_600_000;
    case 'd':
      return n * 86_400_000;
    default:
      return fallbackMs;
  }
}

export function setAuthCookies(
  res: Response,
  config: ConfigService,
  tokens: { access: string; refresh: string; csrf: string },
): void {
  const base = cookieBase(config);
  const accessName = config.get<string>('COOKIE_ACCESS', 'nc_access');
  const refreshName = config.get<string>('COOKIE_REFRESH', 'nc_refresh');
  const csrfName = config.get<string>('COOKIE_CSRF', 'nc_csrf');

  const accessTtlMs = parseTtlMs(config.get('JWT_ACCESS_TTL'), 15 * 60 * 1000);
  const refreshTtlMs = parseTtlMs(config.get('JWT_REFRESH_TTL'), 7 * 24 * 60 * 60 * 1000);

  // The access cookie doubles as the *session marker* read by the server-side
  // gates (Next middleware + the dashboard/onboarding layouts). Server
  // components cannot rotate cookies, so if this cookie dies the moment the
  // JWT expires, every server render bounces an otherwise-refreshable session
  // to /login — the "logged out after 15 minutes" bug. The cookie therefore
  // lives as long as the refresh session; the JWT it carries is still
  // short-lived (JWT_ACCESS_TTL), so the bearer value stays short-lived while
  // the browser client silently rotates it.
  const accessCookieMs = Math.max(accessTtlMs, refreshTtlMs);
  res.cookie(accessName, tokens.access, { ...base, maxAge: accessCookieMs });
  res.cookie(refreshName, tokens.refresh, { ...base, maxAge: refreshTtlMs });
  // Readable by the SPA so it can echo X-CSRF-Token on mutating requests.
  res.cookie(csrfName, tokens.csrf, { ...base, httpOnly: false, maxAge: refreshTtlMs });
  // Also expose via header so the SPA can cache CSRF when document.cookie
  // cannot read a Domain=.nairacloud.xyz cookie (e.g. localhost → prod API).
  res.setHeader('X-CSRF-Token', tokens.csrf);
}

export function clearAuthCookies(res: Response, config: ConfigService): void {
  const base = cookieBase(config);
  const accessName = config.get<string>('COOKIE_ACCESS', 'nc_access');
  const refreshName = config.get<string>('COOKIE_REFRESH', 'nc_refresh');
  const csrfName = config.get<string>('COOKIE_CSRF', 'nc_csrf');
  // Match the flags used when the cookie was set — browsers ignore Clear-Cookie
  // when httpOnly/secure/domain disagree with the stored cookie.
  res.clearCookie(accessName, { ...base, maxAge: 0 });
  res.clearCookie(refreshName, { ...base, maxAge: 0 });
  res.clearCookie(csrfName, { ...base, httpOnly: false, maxAge: 0 });
}

export type ApiErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "CSRF_REJECTED" | "EMAIL_UNVERIFIED" | "INVALID_CREDENTIALS" | "OTP_INVALID" | "OTP_EXPIRED" | "NO_CAPACITY" | "PAYMENT_REQUIRED" | "HOSTNAME_TAKEN" | "HOST_IN_USE" | "SUSPENDED" | "NOT_RUNNING" | "RATE_LIMITED" | "UNKNOWN";

export type ApiEnvelope<T> = { success: true; data: T; meta?: { page: number; limit: number; total: number; totalPages: number }; requestId: string } | { success: false; error: { code: string; message: string; details?: unknown }; requestId: string };

export class ApiError extends Error {
  code: ApiErrorCode;
  requestId: string;
  constructor(code: ApiErrorCode, message: string, requestId: string) {
    super(message);
    this.code = code;
    this.requestId = requestId;
  }
}

/** In-memory CSRF fallback when the cookie Domain is not readable on this origin. */
let csrfToken: string | null = null;

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m?.[1] ? decodeURIComponent(m[1] as string) : null;
}

function rememberCsrf(res: Response): void {
  const header = res.headers.get("X-CSRF-Token");
  if (header) csrfToken = header;
}

function currentCsrf(): string | null {
  const cookie = readCookie("nc_csrf");
  if (cookie) return cookie;
  return csrfToken;
}

const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);
let refreshing: Promise<void> | null = null;

function redirectToLogin(): void {
  if (typeof window === "undefined") return;
  const path = window.location.pathname + window.location.search;
  if (path.startsWith("/login")) return;
  window.location.assign(`/login?next=${encodeURIComponent(path)}`);
}

/** Reject if `promise` has not settled within `ms`. */
function timeoutAfter<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Gzip-compress a JSON string when worthwhile and supported.
 * Always returns a buffered body (Blob/string) with a known length — never a
 * live ReadableStream. Streaming POST bodies without duplex/Content-Length
 * hung session restore on Vercel→API (`Restoring session…` forever).
 *
 * Pipe the source through CompressionStream instead of writing into the
 * writable side manually: `writer.write()` applies backpressure until the
 * readable side is consumed, so awaiting it before reading the output
 * deadlocks for any body above the stream's buffer. That left large requests
 * (node onboarding, plan edits) stuck on "Onboarding…" with no network call.
 * Compression is only an optimisation, so fall back to the raw JSON on any
 * error or if it takes too long.
 */
async function gzipBody(json: string): Promise<{ body: BodyInit; contentEncoding?: string }> {
  if (json.length < 512 || typeof CompressionStream === "undefined") {
    return { body: json };
  }
  try {
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
    const compressed = await timeoutAfter(new Response(stream).arrayBuffer(), 5_000);
    return { body: new Blob([compressed]), contentEncoding: "gzip" };
  } catch {
    return { body: json };
  }
}

async function doRefresh(base: string): Promise<void> {
  if (!refreshing) {
    refreshing = fetch(`${base}/v1/auth/refresh`, { method: "POST", credentials: "include" })
      .then(async (res) => {
        rememberCsrf(res);
        if (!res.ok) {
          throw new ApiError("UNAUTHORIZED", "Session expired", "");
        }
      })
      .finally(() => {
        refreshing = null;
      });
  }
  await refreshing;
}

function parseEnvelope<T>(res: Response): Promise<ApiEnvelope<T> | null> {
  return res.json().catch(() => null) as Promise<ApiEnvelope<T> | null>;
}

function throwApiError<T>(res: Response, parsed: ApiEnvelope<T> | null): never {
  const code = (parsed && !parsed.success ? parsed.error.code : "UNKNOWN") as ApiErrorCode;
  const message = (parsed && !parsed.success ? parsed.error.message : res.statusText) || "Request failed";
  throw new ApiError(code, message, parsed?.requestId ?? "");
}

export function createClient(base: string, opts?: { headers?: Record<string, string> }) {
  const defaultHeaders = opts?.headers ? new Headers(opts.headers) : new Headers();

  async function request<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(defaultHeaders);
    if (init.headers) {
      const extra = init.headers instanceof Headers ? init.headers : new Headers(init.headers);
      extra.forEach((value, key) => headers.set(key, value));
    }
    const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
    if (!isFormData) headers.set("Content-Type", "application/json");

    let requestBody: BodyInit | null = null;
    if (!isFormData && init.body !== undefined) {
      const json = typeof init.body === "string" ? init.body : JSON.stringify(init.body);
      const encoded = await gzipBody(json);
      requestBody = encoded.body;
      if (encoded.contentEncoding) headers.set("Content-Encoding", encoded.contentEncoding);
    }

    if (MUTATING.has(method)) {
      const csrf = currentCsrf();
      if (csrf) headers.set("X-CSRF-Token", csrf);
    }
    const fetchInit: RequestInit = { ...init, method, headers, credentials: "include" };
    if (requestBody !== null) fetchInit.body = requestBody;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30_000);
    try {
      const res = await fetch(`${base}${path}`, { ...fetchInit, signal: controller.signal });
      rememberCsrf(res);
      const parsed = await parseEnvelope<T>(res);
      if (parsed && parsed.success) return parsed.data;

      // Retry 401 with token refresh before failing. Skip credential endpoints —
      // their 401s are bad input, not an expired session.
      const skipRefresh =
        path.includes("/auth/refresh") ||
        /\/auth\/(login|logout|signup|forgot-password|reset-password|resend-verification|verify-email|mfa\/challenge|google)/.test(
          path,
        );
      if (res.status === 401 && !retried && !skipRefresh) {
        try {
          await doRefresh(base);
        } catch {
          redirectToLogin();
          throwApiError(res, parsed);
        }
        return request<T>(path, init, true);
      }
      // Retry CSRF_REJECTED on mutating requests after refreshing CSRF token.
      if (
        res.status === 403 &&
        parsed?.error?.code === "CSRF_REJECTED" &&
        !retried &&
        MUTATING.has(method)
      ) {
        try {
          await doRefresh(base);
        } catch {
          redirectToLogin();
          throwApiError(res, parsed);
        }
        return request<T>(path, init, true);
      }
      if (res.status === 401 && retried) {
        redirectToLogin();
      }
      throwApiError(res, parsed);
    } catch (err) {
      clearTimeout(timeoutId);
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new ApiError("UNKNOWN", "Request timed out. Please try again.", "");
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }
  return {
    get: <T>(p: string, init?: RequestInit) => request<T>(p, init),
    post: <T>(p: string, json?: unknown, init?: RequestInit) => request<T>(p, { ...init, method: "POST", body: JSON.stringify(json ?? {}) }),
    patch: <T>(p: string, json?: unknown, init?: RequestInit) => request<T>(p, { ...init, method: "PATCH", body: JSON.stringify(json ?? {}) }),
    del: <T>(p: string, json?: unknown, init?: RequestInit) => request<T>(p, { ...init, method: "DELETE", body: JSON.stringify(json ?? {}) }),
    upload: <T>(p: string, form: FormData, init?: RequestInit) => request<T>(p, { ...init, method: "POST", body: form }),
  };
}

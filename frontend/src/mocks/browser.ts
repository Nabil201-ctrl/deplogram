import { setupWorker } from "msw/browser"

import { handlers } from "@/mocks/handlers"
import { isLive } from "@/mocks/live-endpoints"

/**
 * "enabled": every endpoint is mocked. "partial": only what the real backend doesn't serve yet
 * (see live-endpoints.ts); the rest goes to NEXT_PUBLIC_API_URL.
 */
const partial = process.env.NEXT_PUBLIC_API_MOCKING === "partial"

export const worker = setupWorker(
  ...(partial ? handlers.filter((h) => !(typeof h.info.path === "string" && isLive(String(h.info.method), h.info.path))) : handlers),
  {
    onUnhandledRequest(req) {
      // When NEXT_PUBLIC_API_URL points at an unreachable host, MSW's passthrough
      // fetch rejects and surfaces as a CORS/NetworkError. Log a clear warning so
      // operators know to fix NEXT_PUBLIC_API_URL (or switch MOCKING=enabled).
      // eslint-disable-next-line no-console
      console.warn(
        `[MSW] Unhandled request to ${req.url} — no mock handler and the request was passed through to the network. ` +
          `If NEXT_PUBLIC_API_URL is set to an unreachable host, set NEXT_PUBLIC_API_MOCKING=enabled or point it at a live backend.`
      )
    },
  }
)

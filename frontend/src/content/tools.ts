import type { FeatureItem } from "@/content/types"

// Source: Product & Technical Brief §1, §8 — six utilities and the Email API.

/** Six utilities — browser tools for the small jobs between commits. */
export const utilities: readonly (FeatureItem & { sample: string })[] = [
  { title: "JSON formatter", description: "Format, validate and minify JSON.", icon: "braces", sample: '{ "ok": true }' },
  { title: "JWT decoder", description: "Inspect the header, claims and expiry.", icon: "key-round", sample: "eyJhbGciOi…" },
  { title: "Base64", description: "Encode and decode text and files.", icon: "binary", sample: "ZGVwbG9ncmFt" },
  { title: "Regex tester", description: "Live matches, groups and flags.", icon: "regex", sample: "/^[a-z-]+$/g" },
  { title: "Cron helper", description: "Build a schedule and read it in plain English.", icon: "calendar-clock", sample: "0 9 * * 1-5" },
  { title: "Webhook tester", description: "Catch, inspect and replay incoming requests.", icon: "webhook", sample: "POST /hook 200" },
]

export type ApiItem = FeatureItem & {
  id: string
  method: "POST" | "GET"
  endpoint: string
  /** Illustrative request body for the showcase. */
  request: string
  response: string
}

/** Email API. Endpoint, request and response stay technical (brief §3). Illustrative, not final. */
export const apis: readonly ApiItem[] = [
  {
    id: "email",
    title: "Email",
    description: "Transactional email from your own domain, with reusable templates.",
    icon: "mail",
    method: "POST",
    endpoint: "/v1/email/send",
    request: `{
  "to": "ada@example.com",
  "template": "order-confirmation",
  "data": { "order": 1042 }
}`,
    response: `{
  "id": "em_2Qp9…",
  "status": "queued"
}`,
  },
]

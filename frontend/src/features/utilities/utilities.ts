import type { IconName } from "@/components/shared/icon"

export const utilityList = [
  { id: "json", title: "JSON formatter", description: "Format or minify JSON and pinpoint syntax errors.", icon: "braces", local: true },
  { id: "jwt", title: "JWT decoder", description: "Inspect claims, check expiry, and verify a token’s signature.", icon: "key-round", local: true },
  { id: "base64", title: "Base64", description: "Encode text and files or decode a Base64 string.", icon: "binary", local: true },
  { id: "regex", title: "Regex tester", description: "Highlight matches, inspect groups, and preview replacements.", icon: "regex", local: true },
  { id: "cron", title: "Cron helper", description: "Translate a cron expression and check upcoming runs.", icon: "calendar-clock", local: true },
  { id: "webhooks", title: "Webhook tester", description: "Capture HTTP requests, inspect payloads, and replay events.", icon: "webhook", local: false },
] as const satisfies readonly { id: string; title: string; description: string; icon: IconName; local: boolean }[]

export type UtilityId = (typeof utilityList)[number]["id"]

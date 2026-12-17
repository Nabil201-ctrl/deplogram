import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"
import type { IconName } from "@/components/shared/icon"

/**
 * Deplogram's Email API as the Galley sees it: the catalog, keys, usage this period,
 * recent requests, and "Try it" — which goes through the Galley's own session
 * (the backend signs it with the workspace's test key), so no secret ever reaches the page.
 *
 *   GET    /v1/apis/usage                     → ApiUsage
 *   GET    /v1/apis/requests?api=             → { items }   newest first, last 50
 *   POST   /v1/apis/try { method, path, body } → { status, durationMs, body }
 *   GET    /v1/api-keys                       → { items }
 *   POST   /v1/api-keys { name, mode, access } → ApiKey & { secret }   the secret, this once
 *   DELETE /v1/api-keys/:id                   → 204
 */

export const API_BASE_URL = "https://api.deplogram.app"

export const apiIds = ["email"] as const
export type ApiId = (typeof apiIds)[number]

export type ApiEndpoint = { method: "GET" | "POST"; path: string; summary: string }

export type ApiInfo = {
  id: ApiId
  name: string
  icon: IconName
  description: string
  /** What one unit of usage is, e.g. "emails". */
  unit: string
  endpoints: readonly ApiEndpoint[]
}

export const apiCatalog: Record<ApiId, ApiInfo> = {
  email: {
    id: "email",
    name: "Email",
    icon: "mail",
    description: "Transactional email — receipts, sign-in links, alerts.",
    unit: "emails",
    endpoints: [
      { method: "POST", path: "/v1/email/send", summary: "Send one email" },
      { method: "POST", path: "/v1/email/batch", summary: "Send up to 100 in one call" },
      { method: "GET", path: "/v1/email/:id", summary: "Delivery status" },
    ],
  },
}

export const apiList = apiIds.map((id) => apiCatalog[id])

// ── Keys ────────────────────────────────────────────────────────────────────────

export const apiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The visible start of the key, e.g. "dpl_live_3fk2". The rest is never shown again. */
  prefix: z.string(),
  mode: z.enum(["live", "test"]),
  /** Which APIs it may call; empty = all (Email). Filter unknown IDs returned by older backend records. */
  access: z
    .array(z.string())
    .default([])
    .transform((items) => items.filter((id): id is ApiId => id === "email")),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable().default(null),
  createdBy: z.string(),
})
export type ApiKey = z.infer<typeof apiKeySchema>

export const createdApiKeySchema = apiKeySchema.extend({ secret: z.string() })
export type CreatedApiKey = z.infer<typeof createdApiKeySchema>

export type NewApiKey = { name: string; mode: ApiKey["mode"]; access: ApiId[] }

// ── Usage and requests ──────────────────────────────────────────────────────────

const apiUsageItemSchema = z.object({
  id: z.string(),
  used: z.number(),
  limit: z.number(),
  /** Share of requests that didn't fail, 0–1. */
  successRate: z.number(),
  p50Ms: z.number(),
  daily: z.array(z.object({ date: z.string(), requests: z.number(), errors: z.number() })),
})

export const apiUsageSchema = z.object({
  period: z.object({ start: z.string(), end: z.string() }),
  apis: z
    .array(apiUsageItemSchema)
    .default([])
    .transform((items) =>
      items.filter((item): item is Omit<z.infer<typeof apiUsageItemSchema>, "id"> & { id: ApiId } => item.id === "email")
    ),
})
export type ApiUsage = z.infer<typeof apiUsageSchema>

export const apiRequestSchema = z.object({
  id: z.string(),
  api: z.enum(apiIds),
  method: z.enum(["GET", "POST"]),
  path: z.string(),
  status: z.number(),
  durationMs: z.number(),
  keyPrefix: z.string(),
  mode: z.enum(["live", "test"]),
  at: z.string(),
})
export type ApiRequest = z.infer<typeof apiRequestSchema>

const rawApiRequestsSchema = z
  .object({
    items: z.array(apiRequestSchema.extend({ api: z.string() })),
  })
  .transform((data) => ({
    items: data.items.filter((item): item is ApiRequest => item.api === "email"),
  }))

export type TryRequest = { method: "GET" | "POST"; path: string; body?: Record<string, unknown> }

export const tryResultSchema = z.object({ status: z.number(), durationMs: z.number(), body: z.unknown() })
export type TryResult = z.infer<typeof tryResultSchema>

const keys = {
  usage: ["apis", "usage"] as const,
  requests: (api?: ApiId) => ["apis", "requests", api ?? "all"] as const,
  keys: ["apis", "keys"] as const,
}

export function useApiUsage() {
  return useQuery({ queryKey: keys.usage, queryFn: () => apiFetch("/v1/apis/usage", { schema: apiUsageSchema }) })
}

export function useApiRequests(api?: ApiId) {
  return useQuery({
    queryKey: keys.requests(api),
    queryFn: () => apiFetch(`/v1/apis/requests${api ? `?api=${api}` : ""}`, { schema: rawApiRequestsSchema }),
    refetchInterval: 15_000,
  })
}

export function useTryApi() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: TryRequest) => apiFetch("/v1/apis/try", { method: "POST", json: request, schema: tryResultSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["apis", "requests"] }),
  })
}

export function useApiKeys() {
  return useQuery({ queryKey: keys.keys, queryFn: () => apiFetch("/v1/api-keys", { schema: z.object({ items: z.array(apiKeySchema) }) }) })
}

export function useCreateApiKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: NewApiKey) => apiFetch("/v1/api-keys", { method: "POST", json: input, schema: createdApiKeySchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.keys }),
  })
}

export function useRevokeApiKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiFetch(`/v1/api-keys/${id}`, { method: "DELETE", schema: z.null() }),
    onSuccess: (_, id) => queryClient.setQueryData<{ items: ApiKey[] }>(keys.keys, (old) => old && { items: old.items.filter((k) => k.id !== id) }),
  })
}

/** "Email" (empty means all remaining platform APIs, which is Email). */
export const accessLabel = (access: readonly ApiId[]) => (access.length === 0 ? "Email" : access.map((id) => apiCatalog[id].name).join(", "))

/** The API a request path belongs to. */
export const apiOfPath = (path: string): ApiId | null => {
  return path.split("/")[2] === "email" ? "email" : null
}

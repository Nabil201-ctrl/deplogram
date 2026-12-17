import { queryOptions, useQuery } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"

/**
 * GET /v1/usage — the workspace's plan limits and what's been used this period, plus the
 * activity behind it. Proposed contract (to agree with the backend); limits, never prices.
 */
export const usageLimitSchema = z.object({
  id: z.enum(["active_deployments", "build_minutes", "bandwidth", "storage", "build_artifact_storage", "object_storage"]),
  label: z.string(),
  used: z.number(),
  limit: z.number(),
  unit: z.enum(["count", "minutes", "bytes"]),
})
export type UsageLimit = z.infer<typeof usageLimitSchema>

export const usageSchema = z.object({
  period: z.object({ start: z.string(), end: z.string() }),
  limits: z.array(usageLimitSchema).default([]),
  /** Requests served across all projects, per day, this period and the one before. */
  requests: z.array(z.object({ date: z.string(), requests: z.number(), previous: z.number() })).default([]),
  /** Builds per day, by outcome. */
  builds: z.array(z.object({ date: z.string(), succeeded: z.number(), failed: z.number() })).default([]),
  bandwidthByProject: z.array(z.object({ projectId: z.string(), name: z.string(), bytes: z.number() })).default([]),
  bandwidthSource: z.enum(["workspace-egress", "partial-workspace-egress", "runtime-proxy"]).default("runtime-proxy"),
  storageByKind: z.array(z.object({ kind: z.string(), bytes: z.number() })).default([]),
  /** Requests by weekday (Mon first) and hour of day, UTC — 7 rows × 24 columns. */
  trafficByHour: z.array(z.array(z.number()).length(24)).length(7),
  /** Share of the period every running deployment answered health checks, 0–1. */
  periodRequests: z.number().optional(),
  uptime: z.number(),
  /** Real CPU/RAM series over the last 24h, measured by the compute provider. */
  compute: z.object({
    range: z.string(),
    available: z.boolean(),
    points: z.array(z.object({ t: z.string(), cpuPct: z.number(), ramMb: z.number(), samples: z.number() })).default([]),
    memoryLimitMb: z.number(),
    cpuLimit: z.number(),
    latest: z.object({ cpuPct: z.number(), ramMb: z.number() }).nullable().default(null),
    averages: z.object({ cpuPct: z.number(), ramMb: z.number() }),
  }),
})
export type Usage = z.infer<typeof usageSchema>

export const usageKeys = {
  all: ["usage"] as const,
  current: () => [...usageKeys.all, "current"] as const,
}

export const usageQuery = () =>
  queryOptions({
    queryKey: usageKeys.current(),
    queryFn: () => apiFetch("/v1/usage", { schema: usageSchema }),
  })

export function useUsage() {
  return useQuery(usageQuery())
}


/** Workspace-scoped compute telemetry; provider wholesale prices are never exposed. */
export const infrastructureUsageSchema = z.object({
  period: z.object({ start: z.string(), asOf: z.string() }),
  totals: z.object({
    instances: z.number(),
    running: z.number(),
    samples: z.number(),
  }),
  items: z.array(z.object({
    instanceId: z.string(),
    status: z.string(),
    plan: z.string(),
    usage: z.object({
      averageCpuPct: z.number(),
      peakRamMb: z.number(),
      peakDiskGb: z.number(),
      latestNetworkMb: z.number(),
      samples: z.number(),
    }),
  })),
})
export type InfrastructureUsage = z.infer<typeof infrastructureUsageSchema>

export const infrastructureUsageQuery = () =>
  queryOptions({
    queryKey: [...usageKeys.all, "infrastructure"] as const,
    queryFn: () => apiFetch("/v1/usage/infrastructure", { schema: infrastructureUsageSchema }),
    staleTime: 30_000,
  })

export function useInfrastructureUsage() {
  return useQuery(infrastructureUsageQuery())
}

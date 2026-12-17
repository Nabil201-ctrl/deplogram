import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"
import { toHost } from "@/lib/format"

/** Brief §5: lifecycle states plus explicit failure states. */
export const deploymentStateSchema = z.enum([
  "QUEUED",
  "BUILDING",
  "BUILT",
  "DEPLOYING",
  "RUNNING",
  "BUILD_FAILED",
  "DEPLOY_FAILED",
  "CRASHED",
  "DELETED",
])

/**
 * A project as lists show it (projects page, switcher, palette). Proposed contract for
 * GET /v1/projects — to confirm with the backend.
 */
export const projectSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  runtime: z.string(),
  /** State of the latest deployment. */
  state: deploymentStateSchema,
  /** Deployment URL host while RUNNING, else null. */
  url: z.string().nullable().transform((url) => url && toHost(url)),
  /** "owner/name" of the connected repository. */
  repository: z.string(),
  /** The branch it deploys from. */
  branch: z.string(),
  target: z.object({ provider: z.enum(['nairacloud', 'ssh']), resourceId: z.string(), label: z.string().optional(), tier: z.enum(['free', 'paid']).optional() }).nullable().optional(),
  /** Last activity (latest deployment, or creation). */
  updatedAt: z.string(),
  latest: z
    .object({
      id: z.string(),
      state: deploymentStateSchema,
      live: z.boolean(),
      sha: z.string(),
      message: z.string(),
      createdAt: z.string(),
    })
    .nullable()
    .optional(),
  /** States of the most recent deployments, newest first (up to 10) — for a history strip. */
  recent: z.array(deploymentStateSchema),
  /** Custom domains attached to this project. */
  customDomains: z.array(z.string()).optional().default([]),
})
export type ProjectSummary = z.infer<typeof projectSummarySchema>

/** GET /v1/projects/:id — the project with its settings. */
export const projectSchema = projectSummarySchema.extend({
  createdAt: z.string(),
  liveDeploymentId: z.string().nullable().default(null),
  envCount: z.number().default(0),
  config: z.object({
    runtimeVersion: z.string(),
    installCommand: z.string().nullable().optional().default(null),
    buildCommand: z.string().nullable().optional().default(null),
    outputDirectory: z.string().nullable().optional().default(null),
    startCommand: z.string().nullable().optional().default(null),
    port: z.number().nullable().optional().default(null),
    rootDirectory: z.string().nullable().optional().default(null),
    healthPath: z.string().nullable().optional(),
    customDomains: z.array(z.string()).nullable().optional(),
  }),
})
export type Project = z.infer<typeof projectSchema>

/** Custom domain as returned by the API. */
export const customDomainSchema = z.object({
  id: z.string(),
  domain: z.string(),
  status: z.enum(['pending', 'verified', 'failed']),
  verifiedAt: z.string().nullable(),
  sslStatus: z.enum(['pending', 'issued', 'failed', 'none']),
  sslExpiresAt: z.string().nullable(),
  dnsRecords: z.object({
    cname: z.object({ name: z.string(), value: z.string() }).optional(),
    a: z.object({ name: z.string(), value: z.string() }).optional(),
    txt: z.object({ name: z.string(), value: z.string() }).optional(),
  }).optional(),
  createdAt: z.string(),
})
export type CustomDomain = z.infer<typeof customDomainSchema>

/** An environment variable as the API shows it: the name, never the value once saved. */
export const envVarRecordSchema = z.object({ key: z.string(), updatedAt: z.string() })
export type EnvVarRecord = z.infer<typeof envVarRecordSchema>

/** Query keys for everything project-related — invalidate `projectKeys.all` after a mutation. */
export const projectKeys = {
  all: ["projects"] as const,
  list: () => [...projectKeys.all, "list"] as const,
  detail: (id: string) => [...projectKeys.all, "detail", id] as const,
  env: (id: string) => [...projectKeys.all, "env", id] as const,
  logs: (id: string) => [...projectKeys.all, "logs", id] as const,
  metrics: (id: string, range: string) => [...projectKeys.all, "metrics", id, range] as const,
  codePadMetrics: (padId: string, range: string) => [...projectKeys.all, "codepad-metrics", padId, range] as const,
}

const isWorking = (state: ProjectSummary["state"]) => ["QUEUED", "BUILDING", "BUILT", "DEPLOYING"].includes(state)

export const projectsQuery = () =>
  queryOptions({
    queryKey: projectKeys.list(),
    queryFn: () => apiFetch("/v1/projects", { schema: z.array(projectSummarySchema) }),
    // Keep building projects moving in lists.
    refetchInterval: (query) => (query.state.data?.some((p) => isWorking(p.state)) ? 3000 : false),
  })

export function useProjects() {
  return useQuery(projectsQuery())
}

export const projectQuery = (id: string) =>
  queryOptions({
    queryKey: projectKeys.detail(id),
    queryFn: () => apiFetch(`/v1/projects/${id}`, { schema: projectSchema }),
    refetchInterval: (query) => (query.state.data && isWorking(query.state.data.state) ? 2000 : false),
  })

export function useProject(id: string) {
  return useQuery(projectQuery(id))
}

// ── Environment ──────────────────────────────────────────────────────────────────

export function useProjectEnv(id: string) {
  return useQuery({ queryKey: projectKeys.env(id), queryFn: () => apiFetch(`/v1/projects/${id}/env`, { schema: z.array(envVarRecordSchema) }) })
}

/**
 * PUT /v1/projects/:id/env — the whole set. `value: null` keeps a variable's saved value (we never
 * have it to send back); a string replaces it. Keys left out are deleted. Applies from the next
 * deployment.
 */
export function useSaveProjectEnv(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (vars: { key: string; value: string | null }[]) => apiFetch(`/v1/projects/${id}/env`, { method: "PUT", json: vars, schema: z.array(envVarRecordSchema) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(projectKeys.env(id), saved)
      return queryClient.invalidateQueries({ queryKey: projectKeys.detail(id) })
    },
  })
}

// ── Settings ─────────────────────────────────────────────────────────────────────

export type ProjectUpdate = { name?: string; branch?: string; config?: Partial<Omit<Project["config"], "runtimeVersion">> }

/** PATCH /v1/projects/:id — rename, change branch or build/start settings (used from the next deployment). */
export function useUpdateProject(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (update: ProjectUpdate) => apiFetch(`/v1/projects/${id}`, { method: "PATCH", json: update, schema: projectSchema }),
    onSuccess: (project) => {
      queryClient.setQueryData(projectKeys.detail(id), project)
      return queryClient.invalidateQueries({ queryKey: projectKeys.list() })
    },
  })
}

// ── Custom domains ──────────────────────────────────────────────────────────────

/** PUT /v1/projects/:id/custom-domains — set custom domains for a project. */
export function useSetCustomDomains(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (domains: string[]) => apiFetch(`/v1/projects/${id}/custom-domains`, { method: "PUT", json: { domains }, schema: projectSchema }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: projectKeys.detail(id) })
      queryClient.invalidateQueries({ queryKey: projectKeys.list() })
    },
  })
}

/** DELETE /v1/projects/:id/custom-domains/:domain — remove a custom domain. */
export function useRemoveCustomDomain(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (domain: string) => apiFetch(`/v1/projects/${id}/custom-domains/${encodeURIComponent(domain)}`, { method: "DELETE", schema: projectSchema }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: projectKeys.detail(id) })
      queryClient.invalidateQueries({ queryKey: projectKeys.list() })
    },
  })
}

/** POST /v1/projects/:id/custom-domains/verify — verify DNS records for custom domains. */
export function useVerifyCustomDomains(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => apiFetch(`/v1/projects/${id}/custom-domains/verify`, { method: "POST", schema: projectSchema.extend({ domainChecks: z.array(z.object({ domain: z.string(), owned: z.boolean(), routed: z.boolean() })) }) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: projectKeys.detail(id) })
      queryClient.invalidateQueries({ queryKey: projectKeys.list() })
    },
  })
}

/** GET /v1/git/repositories/:repositoryId/directory - list directory contents */
export const repositoryDirectoryQuery = (repositoryId: string, path: string, branch?: string) =>
  queryOptions({
    queryKey: ["repository-directory", repositoryId, path, branch],
    queryFn: () =>
      apiFetch(
        `/v1/git/repositories/${repositoryId}/directory?path=${encodeURIComponent(path ?? "")}&branch=${encodeURIComponent(branch ?? "main")}`,
        {
          schema: z.object({
            id: z.string(),
            type: z.enum(["file", "directory"]),
            path: z.string(),
            size: z.number(),
          }).array(),
        },
      ),
    enabled: Boolean(repositoryId),
  })

export function useRepositoryDirectory(repositoryId: string, path: string, branch?: string) {
  return useQuery(repositoryDirectoryQuery(repositoryId, path, branch))
}

/** GET /v1/git/repositories/:repositoryId/directory - list directory contents */
export const directoryEntrySchema = z.object({
  id: z.string(),
  type: z.enum(["file", "directory"]),
  path: z.string(),
  size: z.number(),
})
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>

export const directoryQuery = (repositoryId: string, path: string, branch?: string) =>
  queryOptions({
    queryKey: ["repository-directory", repositoryId, path, branch],
    queryFn: () =>
      apiFetch(
        `/v1/git/repositories/${repositoryId}/directory?path=${encodeURIComponent(path ?? "")}&branch=${encodeURIComponent(branch ?? "main")}`,
        {
          schema: directoryEntrySchema.array(),
        },
      ),
    enabled: Boolean(repositoryId),
  })

export function useDirectory(repositoryId: string, path: string, branch?: string) {
  return useQuery(directoryQuery(repositoryId, path, branch))
}

export const setRootDirectoryMutation = () =>
  useMutation({
    mutationFn: ({ repositoryId, directoryPath }: { repositoryId: string; directoryPath: string }) =>
      apiFetch(`/v1/git/repositories/${repositoryId}/directory`, {
        method: "POST",
        json: { directoryPath },
        schema: z.object({ id: z.string(), directoryPath: z.string() }),
      }),
  })

export function useSetRootDirectory(repositoryId: string) {
  const queryClient = useQueryClient()
  const mutation = setRootDirectoryMutation()
  const setRootDirectory = async (directoryPath: string) => {
    const result = await mutation.mutateAsync({ repositoryId, directoryPath })
    return result
  }
  return { setRootDirectory, mutateAsync: mutation.mutateAsync, pending: mutation.isPending }
}

// ── Runtime logs ─────────────────────────────────────────────────────────────────

export const runtimeLogLineSchema = z.object({
  n: z.number(),
  at: z.string(),
  level: z.enum(["info", "warn", "error"]),
  /** "request" lines are the platform's access log; "app" lines are what the app printed. */
  source: z.enum(["request", "app"]),
  text: z.string(),
})
export type RuntimeLogLine = z.infer<typeof runtimeLogLineSchema>

export const runtimeLogsSchema = z.object({
  lines: z.array(runtimeLogLineSchema),
  /** False when nothing is running — the log is history only. */
  live: z.boolean(),
})
type RuntimeLogs = z.infer<typeof runtimeLogsSchema>

/**
 * GET /v1/projects/:id/logs?after=n — the live deployment's runtime log, streamed by appending
 * lines after the last one we have (polling for now). Keeps the newest 1,000 lines.
 * TODO: switch to the realtime channel (SSE/WebSocket) when the backend has one.
 */
export function useRuntimeLogs(id: string, { paused = false }: { paused?: boolean } = {}) {
  const queryClient = useQueryClient()
  const queryKey = projectKeys.logs(id)
  return useQuery({
    queryKey,
    queryFn: async (): Promise<RuntimeLogs> => {
      const previous = queryClient.getQueryData<RuntimeLogs>(queryKey)
      const after = previous?.lines.at(-1)?.n ?? 0
      const next = await apiFetch(`/v1/projects/${id}/logs?after=${after}`, { schema: runtimeLogsSchema })
      return { ...next, lines: [...(after ? previous!.lines : []), ...next.lines].slice(-1000) }
    },
    refetchInterval: (query) => (paused || query.state.data?.live === false ? false : 1500),
    staleTime: Infinity,
  })
}

// ── Metrics ──────────────────────────────────────────────────────────────────────

export const metricsRangeSchema = z.enum(["1h", "24h", "7d"])
export type MetricsRange = z.infer<typeof metricsRangeSchema>

export const projectMetricsSchema = z.object({
  range: metricsRangeSchema,
  asOf: z.string().optional(),
  summary: z.object({ requests: z.number(), errorRate: z.number(), p95: z.number(), uptime: z.number() }),
  /** UTC-aligned buckets (5 min for 1h, 1 h for 24h, 1 day for 7d). */
  series: z.array(
    z.object({
      t: z.string(),
      requests: z.number(),
      errors: z.number(),
      samples: z.number().optional(),
      p50: z.number(),
      p95: z.number(),
      cpu: z.number(),
      memory: z.number(),
    })
  ),
  /** Requests by status class over the range. */
  statuses: z.object({ ok: z.number(), redirect: z.number(), clientError: z.number(), serverError: z.number() }),
  /** Busiest paths. */
  paths: z.array(z.object({ path: z.string(), requests: z.number(), p95: z.number() })),
  /** Container memory limit in MB. */
  memoryLimit: z.number(),
  /** Real CPU/RAM telemetry availability from the assigned NairaCloud instance. */
  compute: z.object({ available: z.boolean(), samples: z.number(), cpuLimit: z.number() }).optional(),
  /** Whether request metrics are collected at all; false means unknown, not zero. */
  traffic: z.object({ available: z.boolean() }).optional(),
})
export type ProjectMetrics = z.infer<typeof projectMetricsSchema>

/** GET /v1/projects/:id/metrics?range= — traffic, latency and resources for the live deployment. */
export function useProjectMetrics(id: string, range: MetricsRange, deploymentId?: string) {
  return useQuery({
    queryKey: [...projectKeys.metrics(id, range), deploymentId],
    enabled: Boolean(id),
    queryFn: () => apiFetch(`/v1/projects/${id}/metrics?range=${range}${deploymentId ? `&deploymentId=${encodeURIComponent(deploymentId)}` : ""}`, { schema: projectMetricsSchema }),
    refetchInterval: 30_000,
  })
}

// ── CodePad metrics ──────────────────────────────────────────────────────────────

export const codePadMetricsSchema = z.object({
  range: metricsRangeSchema,
  summary: z.object({
    avgCpu: z.number(),
    peakCpu: z.number(),
    avgMemory: z.number(),
    peakMemory: z.number(),
    sampleCount: z.number(),
  }),
  series: z.array(
    z.object({
      t: z.string(),
      cpu: z.number(),
      memory: z.number(),
      samples: z.number().optional(),
    })
  ),
  latest: z.object({ t: z.string(), cpu: z.number(), memory: z.number() }).nullable().optional(),
})
export type CodePadMetrics = z.infer<typeof codePadMetricsSchema>

/** GET /v1/pads/:id/metrics?range= — CodePad resource usage (CPU/memory over time). */
export function useCodePadMetrics(padId: string, range: MetricsRange) {
  return useQuery({
    queryKey: projectKeys.codePadMetrics(padId, range),
    enabled: Boolean(padId),
    queryFn: () => apiFetch(`/v1/pads/${padId}/metrics?range=${range}`, { schema: codePadMetricsSchema }),
    refetchInterval: 5_000,
  })
}

// ── Workspace traffic ────────────────────────────────────────────────────────────

export const trafficSchema = z.object({
  /** Every request in the last ~65s across live projects. */
  requests: z.array(z.object({ at: z.string(), projectId: z.string(), error: z.boolean(), /** City code — see features/overview/cities.ts */ city: z.string() })),
  liveProjects: z.number(),
})
export type Traffic = z.infer<typeof trafficSchema>

/**
 * GET /v1/traffic — the last minute of requests across every live project, for the Overview's
 * live signal and each project's heartbeat. Polled; proposed contract.
 * TODO: switch to the realtime channel (SSE/WebSocket) when the backend has one.
 */
export function useWorkspaceTraffic() {
  return useQuery({
    queryKey: [...projectKeys.all, "traffic"],
    queryFn: () => apiFetch("/v1/traffic", { schema: trafficSchema }),
    refetchInterval: 1500,
  })
}


/** DELETE /v1/projects/:id - delete a project and free its instance capacity */
export const deleteProjectMutation = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/v1/projects/${id}`, {
        method: "DELETE",
        schema: z.object({ id: z.string() }).nullable(),
      }),
    onSuccess: (_result, id) => {
      queryClient.removeQueries({ queryKey: projectKeys.detail(id) })
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: projectKeys.all }),
        queryClient.invalidateQueries({ queryKey: ["usage"] }),
        queryClient.invalidateQueries({ queryKey: ["git"] }),
      ])
    },
  })
}

export function useDeleteProject() {
  const mutation = deleteProjectMutation()
  const deleteProject = (id: string) => mutation.mutateAsync(id)
  return { deleteProject, mutateAsync: mutation.mutateAsync, pending: mutation.isPending }
}

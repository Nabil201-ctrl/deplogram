import { keepPreviousData, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"
import { notify } from "@/components/feedback"

export const migrationStatusSchema = z.enum([
  "DRAFT",
  "DISCOVERING",
  "DISCOVERED",
  "ASSESSING",
  "ASSESSED",
  "AWAITING_APPROVAL",
  "QUEUED",
  "RUNNING",
  "AWAITING_VERIFICATION",
  "CUTOVER_PENDING",
  "COMPLETED",
  "FAILED",
])

export const migrationSchema = z.object({
  id: z.string(),
  name: z.string().nullable().default(null),
  source: z.object({
    host: z.string(),
    port: z.number(),
    username: z.string(),
    authMethod: z.enum(["ssh-key", "ssh-password"]),
    label: z.string().nullable().default(null),
    hostKeyFingerprint: z.string().nullable().default(null),
    hostKeyFingerprintPending: z.string().nullable().optional().default(null),
    hostKeyConfirmedAt: z.string().nullable().optional().default(null),
    resolvedIp: z.string().nullable().optional().default(null),
  }),
  destinationInstanceId: z.string().nullable().default(null),
  status: migrationStatusSchema,
  stage: z.string(),
  progress: z.number().default(0),
  selectedApplicationIds: z.array(z.string()).default([]),
  selectedDatabaseIds: z.array(z.string()).default([]),
  approvedAt: z.string().nullable().default(null),
  startedAt: z.string().nullable().default(null),
  completedAt: z.string().nullable().default(null),
  verification: z
    .object({
      confirmed: z.boolean().default(false),
      notes: z.string().nullable().default(null),
      verifiedAt: z.string().nullable().default(null),
    })
    .default(() => ({ confirmed: false, notes: null, verifiedAt: null })),
  cutover: z
    .object({
      confirmed: z.boolean().default(false),
      confirmedAt: z.string().nullable().default(null),
      dnsChangedByCustomer: z.boolean().default(false),
    })
    .default(() => ({ confirmed: false, confirmedAt: null, dnsChangedByCustomer: false })),
  error: z
    .object({
      stage: z.string().nullable().default(null),
      code: z.string().nullable().default(null),
      message: z.string().nullable().default(null),
      retryable: z.boolean().default(false),
      at: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
  warnings: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type Migration = z.infer<typeof migrationSchema>

export const applicationSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  manager: z.string(),
  rootPath: z.string().nullable().default(null),
  entrypoint: z.string().nullable().default(null),
  port: z.number().nullable().default(null),
  envFiles: z.array(z.string()).default([]),
  envKeys: z.array(z.string()).default([]),
  dependencies: z.array(z.string()).default([]),
  databaseIds: z.array(z.string()).default([]),
  domains: z.array(z.string()).default([]),
  migratable: z.boolean().default(false),
  requiresDocker: z.boolean().default(false),
  requiresPrivileged: z.boolean().default(false),
  notes: z.array(z.string()).default([]),
})
export type Application = z.infer<typeof applicationSchema>

export const databaseSchema = z.object({
  id: z.string(),
  engine: z.string(),
  version: z.string().nullable().default(null),
  port: z.number().nullable().default(null),
  envFile: z.string().nullable().default(null),
  envKey: z.string().nullable().default(null),
  migratable: z.boolean().default(false),
  notes: z.array(z.string()).default([]),
})
export type Database = z.infer<typeof databaseSchema>

export const compatibilityReportSchema = z.object({
  generatedAt: z.string(),
  destinationInstanceId: z.string().nullable().optional(),
  destinationNodeId: z.string().nullable().optional(),
  destinationNodeName: z.string().nullable().optional(),
  targetCluster: z
    .object({
      nodeId: z.string(),
      nodeName: z.string(),
      runtime: z.string(),
      allowsContainerization: z.boolean(),
      region: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  selectedCapSet: z.string().optional(),
  applications: z
    .array(
      z.object({
        applicationId: z.string(),
        name: z.string(),
        compatibility: z.string(),
        requiresDocker: z.boolean().default(false),
        requiresPrivileged: z.boolean().default(false),
        reasons: z.array(z.string()).default([]),
        recommendedRuntime: z.string().default("systemd"),
      }),
    )
    .default([]),
  databases: z
    .array(
      z.object({
        databaseId: z.string(),
        engine: z.string(),
        compatibility: z.string(),
        reasons: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  requirements: z.object({
    cpu: z.number(),
    ramMb: z.number(),
    storageGb: z.number(),
    needsDocker: z.boolean(),
    needsPrivileged: z.boolean(),
  }),
  ready: z.boolean().default(false),
  blockers: z.array(z.string()).default([]),
  warnings: z.array(z.string()).default([]),
})
export type CompatibilityReport = z.infer<typeof compatibilityReportSchema>

export const migrationAiInsightsSchema = z
  .object({
    summary: z.string().default(""),
    highlights: z.array(z.string()).default([]),
    risks: z.array(z.string()).default([]),
    nextSteps: z.array(z.string()).default([]),
    model: z.string().optional(),
    generatedAt: z.string().optional(),
  })
  .nullable()
  .default(null)
export type MigrationAiInsights = z.infer<typeof migrationAiInsightsSchema>

export const migrationManifestSchema = z.object({
  id: z.string(),
  migrationId: z.string(),
  source: z.any(),
  runtimes: z.array(z.object({ name: z.string(), version: z.string() })).default([]),
  applications: z.array(applicationSchema).default([]),
  databases: z.array(databaseSchema).default([]),
  containers: z.array(z.any()).default([]),
  volumes: z.array(z.any()).default([]),
  networking: z
    .object({
      proxies: z.array(z.any()).default([]),
      domains: z.array(z.string()).default([]),
      openPorts: z.array(z.any()).default([]),
    })
    .default({ proxies: [], domains: [], openPorts: [] }),
  cron: z.array(z.any()).default([]),
  requirements: z.any(),
  compatibility: compatibilityReportSchema.nullable().default(null),
  aiInsights: migrationAiInsightsSchema,
  warnings: z.array(z.string()).default([]),
  discoveredAt: z.string().nullable().default(null),
})
export type MigrationManifest = z.infer<typeof migrationManifestSchema>

export const migrationLogSchema = z.object({
  id: z.string(),
  stage: z.string().nullable().default(null),
  level: z.string(),
  message: z.string(),
  createdAt: z.string(),
})
export type MigrationLog = z.infer<typeof migrationLogSchema>

// Action endpoints return different shapes (status stub, migration, or compatibility report).
// Callers invalidate queries and ignore the body, so accept any successful payload.
const actionResponseSchema = z.unknown()

export const migrationKeys = {
  all: ["migrations"] as const,
  list: () => [...migrationKeys.all, "list"] as const,
  detail: (id: string) => [...migrationKeys.all, "detail", id] as const,
  manifest: (id: string) => [...migrationKeys.all, "manifest", id] as const,
  logs: (id: string) => [...migrationKeys.all, "logs", id] as const,
}

const ACTIVE_STATUSES = new Set(["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"])

export const migrationListQuery = () =>
  queryOptions({
    queryKey: migrationKeys.list(),
    queryFn: () => apiFetch<Migration[]>("/v1/migrations", { schema: z.array(migrationSchema) }),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    refetchInterval: (q) => (q.state.data?.some((m) => ACTIVE_STATUSES.has(m.status)) ? 4000 : false),
  })

export function useMigrations() {
  return useQuery(migrationListQuery())
}

export const migrationDetailQuery = (id: string) =>
  queryOptions({
    queryKey: migrationKeys.detail(id),
    queryFn: () => apiFetch<Migration>(`/v1/migrations/${id}`, { schema: migrationSchema }),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data && ACTIVE_STATUSES.has(q.state.data.status) ? 4000 : false),
  })

export function useMigration(id: string) {
  return useQuery(migrationDetailQuery(id))
}

export const migrationManifestQuery = (id: string) =>
  queryOptions({
    queryKey: migrationKeys.manifest(id),
    queryFn: () => apiFetch<MigrationManifest>(`/v1/migrations/${id}/manifest`, { schema: migrationManifestSchema }),
    enabled: Boolean(id),
  })

export function useMigrationManifest(id: string, enabled = true) {
  return useQuery({ ...migrationManifestQuery(id), enabled: enabled && Boolean(id) })
}

export const migrationLogsQuery = (id: string) =>
  queryOptions({
    queryKey: migrationKeys.logs(id),
    queryFn: () => apiFetch<MigrationLog[]>(`/v1/migrations/${id}/logs?limit=300`, { schema: z.array(migrationLogSchema) }),
    enabled: Boolean(id),
    refetchInterval: 5000,
  })

export function useMigrationLogs(id: string) {
  return useQuery(migrationLogsQuery(id))
}

export const createMigrationSchema = z.object({
  name: z.string().max(80).optional(),
  sourceHost: z.string().min(1).max(253),
  sourcePort: z.coerce.number().int().min(1).max(65535).default(22),
  username: z.string().min(1).max(64),
  authMethod: z.enum(["ssh-key", "ssh-password"]),
  password: z.string().max(1024).optional(),
  privateKey: z.string().max(20000).optional(),
  passphrase: z.string().max(1024).optional(),
  destinationInstanceId: z.string().optional(),
  label: z.string().max(200).optional(),
})
export type CreateMigrationInput = z.infer<typeof createMigrationSchema>

export function useCreateMigration() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateMigrationInput) =>
      apiFetch<Migration>("/v1/migrations", { method: "POST", json: input, schema: migrationSchema }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: migrationKeys.all })
    },
    onError: (error) => notify.error(error instanceof Error ? error : new Error(String(error)), { title: "We couldn't start that migration." }),
  })
}

function useMigrationAction<TInput>(id: string, path: string, onDone?: () => void) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input?: TInput) =>
      apiFetch(`/v1/migrations/${id}/${path}`, {
        method: "POST",
        json: input ?? {},
        schema: actionResponseSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: migrationKeys.all })
      void queryClient.invalidateQueries({ queryKey: migrationKeys.detail(id) })
      void queryClient.invalidateQueries({ queryKey: migrationKeys.manifest(id) })
      void queryClient.invalidateQueries({ queryKey: migrationKeys.logs(id) })
      onDone?.()
    },
    onError: (error) => notify.error(error instanceof Error ? error : new Error(String(error)), { title: "That migration action didn't complete." }),
  })
}

export function useDiscoverMigration(id: string) {
  return useMigrationAction<undefined>(id, "discover")
}

export function useConfirmMigrationHostKey(id: string) {
  return useMigrationAction<{ fingerprint: string }>(id, "confirm-host-key")
}

export function useAssessMigration(id: string) {
  return useMigrationAction<{ destinationInstanceId?: string }>(id, "assess")
}

export function useApproveMigration(id: string) {
  return useMigrationAction<{
    selectedApplicationIds: string[]
    selectedDatabaseIds: string[]
    destinationInstanceId?: string
    confirm: boolean
  }>(id, "approve")
}

export function useExecuteMigration(id: string) {
  return useMigrationAction<undefined>(id, "execute")
}

export function useResumeMigration(id: string) {
  return useMigrationAction<undefined>(id, "resume")
}

export function useVerifyMigration(id: string) {
  return useMigrationAction<{ confirmed: boolean; notes?: string }>(id, "verify")
}

export function useCutoverMigration(id: string) {
  return useMigrationAction<{ confirm: boolean; dnsChangedByCustomer: boolean }>(id, "cutover")
}

export function useDeleteMigration() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ ok: boolean }>(`/v1/migrations/${id}`, { method: "DELETE", schema: z.object({ ok: z.boolean() }) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: migrationKeys.all })
    },
    onError: (error) => notify.error(error instanceof Error ? error : new Error(String(error)), { title: "We couldn't delete that migration." }),
  })
}

import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"
import { createProjectResultSchema } from "@/features/deploy/deploy"
import { deploymentKeys, deploymentQuery } from "@/features/deployments/deployments"
import { projectKeys } from "@/features/projects/projects"

/**
 * CodePad: small standalone projects ("pads") edited in the browser — a few files and a runtime —
 * that can be run, previewed and deployed as a real project. The backend serves these endpoints
 * under /v1.
 *
 *   GET    /v1/pads                              → PadSummary[]
 *   POST   /v1/pads  { name, template }          → Pad
 *   GET    /v1/pads/:id                          → Pad
 *   PATCH  /v1/pads/:id  { name }                → Pad
 *   DELETE /v1/pads/:id                          → 204
 *   PUT    /v1/pads/:id/files  { path, content } → PadFile (create or save)
 *   POST   /v1/pads/:id/files/rename { from, to } → Pad
 *   DELETE /v1/pads/:id/files?path=…             → Pad
 *   POST   /v1/pads/:id/runs                     → { id }
 *   POST   /v1/pads/:id/runs/:runId/stop         → 204
 *   POST   /v1/pads/:id/deploy                   → { project, deployment }
 *   GET    /v1/runs/:id/logs?after=n             → { lines, done, exitCode }
 */

export const padTemplates = [
  { id: "static", runtime: "static", label: "Static site", description: "HTML, CSS and JavaScript, with a live preview.", available: true },
  { id: "node", runtime: "node", label: "Node.js", description: "A small HTTP server on Node 22. Uses package.json.", available: true },
  { id: "python", runtime: "python", label: "Python", description: "A Python 3.12 script.", available: true },
  { id: "java", runtime: "java", label: "Java", description: "Java 21 runtime (coming soon).", available: false },
  { id: "go", runtime: "go", label: "Go", description: "Go runtime (coming soon).", available: false },
  { id: "php", runtime: "php", label: "PHP", description: "PHP runtime (coming soon).", available: false },
  { id: "ruby", runtime: "ruby", label: "Ruby", description: "Ruby runtime (coming soon).", available: false },
  { id: "rust", runtime: "rust", label: "Rust", description: "Rust toolchain (coming soon).", available: false },
] as const
export type PadTemplate = (typeof padTemplates)[number]["id"]
export type CreatablePadTemplate = Extract<(typeof padTemplates)[number], { available: true }>["id"]

export const padFileSchema = z.object({
  path: z.string(),
  content: z.string(),
  updatedAt: z.string(),
})
export type PadFile = z.infer<typeof padFileSchema>

export const padSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  runtime: z.string(),
  fileCount: z.number(),
  /** File paths, for previews in the list (no contents). */
  paths: z.array(z.string()),
  updatedAt: z.string(),
  /** Set once the pad has been deployed: the project it became. */
  projectId: z.string().nullable(),
})
export type PadSummary = z.infer<typeof padSummarySchema>

export const padSchema = padSummarySchema.omit({ fileCount: true, paths: true }).extend({
  files: z.array(padFileSchema),
  /** The file to open first. */
  entry: z.string(),
})
export type Pad = z.infer<typeof padSchema>

export const runLogLineSchema = z.object({
  n: z.number(),
  at: z.string(),
  text: z.string(),
  stream: z.enum(["stdout", "stderr"]),
})
export const runLogsSchema = z.object({
  lines: z.array(runLogLineSchema),
  done: z.boolean(),
  /** null while running. */
  exitCode: z.number().nullable(),
})
export type RunLogs = z.infer<typeof runLogsSchema>

export const padKeys = {
  all: ["pads"] as const,
  list: () => [...padKeys.all, "list"] as const,
  detail: (id: string) => [...padKeys.all, "detail", id] as const,
  run: (runId: string) => [...padKeys.all, "run", runId] as const,
}

export const padsQuery = () =>
  queryOptions({
    queryKey: padKeys.list(),
    queryFn: () => apiFetch("/v1/pads", { schema: z.array(padSummarySchema) }),
  })

export function usePads() {
  return useQuery(padsQuery())
}

export const padQuery = (id: string) =>
  queryOptions({
    queryKey: padKeys.detail(id),
    queryFn: () => apiFetch(`/v1/pads/${id}`, { schema: padSchema }),
    // The editor holds the working copy; don't refetch underneath someone's typing.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })

export function usePad(id: string) {
  return useQuery(padQuery(id))
}

export function useCreatePad() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string; template: CreatablePadTemplate }) => apiFetch("/v1/pads", { method: "POST", json: input, schema: padSchema }),
    onSuccess: (pad) => {
      queryClient.setQueryData(padKeys.detail(pad.id), pad)
      void queryClient.invalidateQueries({ queryKey: padKeys.list() })
    },
  })
}

export function useRenamePad(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => apiFetch(`/v1/pads/${id}`, { method: "PATCH", json: { name }, schema: padSchema }),
    onSuccess: (pad) => {
      queryClient.setQueryData(padKeys.detail(id), pad)
      void queryClient.invalidateQueries({ queryKey: padKeys.list() })
    },
  })
}

export function useDeletePad() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiFetch(`/v1/pads/${id}`, { method: "DELETE", schema: z.null() }),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: padKeys.detail(id) })
      void queryClient.invalidateQueries({ queryKey: padKeys.list() })
    },
  })
}

/** Create or save one file, keeping the cached pad detail up to date for back/forward navigation. */
export function useSaveFile(padId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (file: { path: string; content: string }) =>
      apiFetch(`/v1/pads/${padId}/files`, { method: "PUT", json: file, schema: padFileSchema }),
    onSuccess: (saved) => {
      queryClient.setQueryData<Pad>(padKeys.detail(padId), (old) => {
        if (!old) return old
        const exists = old.files.some((f) => f.path === saved.path)
        const files = exists
          ? old.files.map((f) => (f.path === saved.path ? saved : f))
          : [...old.files, saved].sort((a, b) => a.path.localeCompare(b.path))
        return { ...old, updatedAt: saved.updatedAt, files }
      })
      void queryClient.invalidateQueries({ queryKey: padKeys.list() })
    },
  })
}

export function useRenameFile(padId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { from: string; to: string }) =>
      apiFetch(`/v1/pads/${padId}/files/rename`, { method: "POST", json: input, schema: padSchema }),
    onSuccess: (pad) => {
      queryClient.setQueryData(padKeys.detail(padId), pad)
      void queryClient.invalidateQueries({ queryKey: padKeys.list() })
    },
  })
}

export function useDeleteFile(padId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (path: string) =>
      apiFetch(`/v1/pads/${padId}/files?path=${encodeURIComponent(path)}`, { method: "DELETE", schema: padSchema }),
    onSuccess: (pad) => {
      queryClient.setQueryData(padKeys.detail(padId), pad)
      void queryClient.invalidateQueries({ queryKey: padKeys.list() })
    },
  })
}

/** Start a run of the pad's saved files. */
export function useRunPad(padId: string) {
  return useMutation({
    mutationFn: () => apiFetch(`/v1/pads/${padId}/runs`, { method: "POST", schema: z.object({ id: z.string() }) }),
  })
}

/** Stop a running pad run and settle the cached log poll immediately. */
export function useStopRunPad(padId: string, runId: string | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => apiFetch(`/v1/pads/${padId}/runs/${runId}/stop`, { method: "POST", schema: z.null() }),
    onSuccess: () => {
      if (!runId) return
      queryClient.setQueryData<RunLogs>(padKeys.run(runId), (prev) =>
        prev ? { ...prev, done: true, exitCode: prev.exitCode ?? 130 } : prev
      )
      void queryClient.invalidateQueries({ queryKey: padKeys.run(runId) })
    },
  })
}

/**
 * Deploy what's saved: the first time, the pad becomes a project (named after the pad) and its
 * first deployment starts; after that, each deploy is a new deployment of that project.
 */
export function useDeployPad(padId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => apiFetch(`/v1/pads/${padId}/deploy`, { method: "POST", schema: createProjectResultSchema }),
    onSuccess: ({ project, deployment }) => {
      queryClient.setQueryData(deploymentQuery(deployment.id).queryKey, deployment)
      queryClient.setQueryData<Pad>(padKeys.detail(padId), (pad) => (pad ? { ...pad, projectId: project.id } : pad))
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: padKeys.list() }),
        queryClient.invalidateQueries({ queryKey: projectKeys.all }),
        queryClient.invalidateQueries({ queryKey: deploymentKeys.all }),
        queryClient.invalidateQueries({ queryKey: ["usage"] }),
      ])
    },
  })
}

/**
 * A run's output, streamed like a build log: each fetch asks only for lines after the last one we
 * have and appends them, polling until the run ends.
 */
export function useRunLogs(runId: string | null) {
  const queryClient = useQueryClient()
  const queryKey = padKeys.run(runId ?? "none")
  return useQuery({
    queryKey,
    enabled: runId != null,
    queryFn: async (): Promise<RunLogs> => {
      const previous = queryClient.getQueryData<RunLogs>(queryKey)
      const after = previous?.lines.at(-1)?.n ?? 0
      const next = await apiFetch(`/v1/runs/${runId}/logs?after=${after}`, { schema: runLogsSchema })
      return { ...next, lines: after ? [...previous!.lines, ...next.lines] : next.lines }
    },
    refetchInterval: (query) => (query.state.data?.done ? false : 600),
    staleTime: Infinity,
  })
}

/** Monaco language id for a file path (moved to lib/languages). */
export { languageOf } from "@/lib/languages"

// ── Terminal ──────────────────────────────────────────────────────────────

export const terminalOutputLineSchema = z.object({
  n: z.number(),
  at: z.string(),
  text: z.string(),
  stream: z.enum(["stdout", "stderr"]).optional(),
  level: z.enum(["info", "warn", "error"]).optional(),
}).transform(({ stream, level, ...line }) => ({
  ...line,
  stream: stream ?? (level === "error" ? "stderr" : "stdout"),
}))
export type TerminalOutputLine = z.infer<typeof terminalOutputLineSchema>

export const terminalOutputSchema = z.object({
  lines: z.array(terminalOutputLineSchema),
  active: z.boolean().optional(),
  done: z.boolean().optional(),
  exitCode: z.number().nullable().optional(),
}).transform(({ lines, active, done, exitCode }) => ({
  lines,
  active: active ?? !done,
  exitCode: exitCode ?? null,
}))
export type TerminalOutput = z.infer<typeof terminalOutputSchema>

/** Send a shell command to run in the pad's working directory; creates a fresh session if needed. */
export function useTerminalCommand(padId: string, termId: string | null, active = true) {
  return useMutation({
    mutationFn: async (command: string): Promise<{ id: string }> => {
      let sessionId = termId && active ? termId : null
      if (!sessionId) {
        const session = await apiFetch(`/v1/pads/${padId}/terminal`, {
          method: "POST",
          schema: z.object({ id: z.string() }),
        })
        sessionId = session.id
      }

      await apiFetch(`/v1/pads/terminal/${encodeURIComponent(sessionId)}/input`, {
        method: "POST",
        json: { input: `${command}\n` },
        schema: z.null(),
      })

      return { id: sessionId }
    },
  })
}

export async function closeTerminalSession(sessionId: string) {
  try {
    await apiFetch(`/v1/pads/terminal/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
      schema: z.null(),
    })
  } catch {}
}

/** Poll a terminal session's output lines after a cursor. */
export function useTerminalOutput(padId: string, termId: string | null) {
  const queryClient = useQueryClient()
  const queryKey = [...padKeys.all, "terminal", padId, termId ?? "none"] as const
  return useQuery({
    queryKey,
    enabled: termId != null,
    queryFn: async (): Promise<TerminalOutput> => {
      const previous = queryClient.getQueryData<TerminalOutput>(queryKey)
      const after = previous?.lines.at(-1)?.n ?? 0
      const next = await apiFetch(
        `/v1/pads/terminal/${encodeURIComponent(termId!)}/logs?after=${after}`,
        { schema: terminalOutputSchema },
      )
      return { ...next, lines: after ? [...previous!.lines, ...next.lines] : next.lines }
    },
    refetchInterval: (query) => (query.state.data?.active ? 600 : false),
    staleTime: 0,
  })
}

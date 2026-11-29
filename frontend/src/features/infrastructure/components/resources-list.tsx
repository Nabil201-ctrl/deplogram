"use client"

import * as React from "react"
import { z } from "zod"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import { apiFetch } from "@/lib/api-client"

const resourceSchema = z.object({
  id: z.string(), workspaceId: z.string(), kind: z.enum(["instance", "cluster", "node"]),
  name: z.string(), status: z.enum(["provisioning", "running", "stopped", "failed", "deleting", "unknown"]),
  provider: z.string(), region: z.string().nullable(), legacyResourceId: z.string().nullable(),
  cpu: z.number().nullable(), memoryMb: z.number().nullable(), diskGb: z.number().nullable(),
  createdAt: z.string(), updatedAt: z.string(),
})
const resourcesSchema = z.array(resourceSchema)
type Resource = z.infer<typeof resourceSchema>

const statusStyles: Record<Resource["status"], string> = {
  running: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  provisioning: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  stopped: "border-border bg-muted text-muted-foreground",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  deleting: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  unknown: "border-border bg-muted text-muted-foreground",
}

function capacity(value: number | null, unit: string) {
  return value === null ? "—" : `${value} ${unit}`
}

export function InfrastructureResourcesList() {
  const [resources, setResources] = React.useState<Resource[]>([])
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)

  const load = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setResources(await apiFetch("/v1/infrastructure/resources", { method: "GET", schema: resourcesSchema }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't load compute resources.")
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => { void load() }, [load])

  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Instances, clusters and nodes owned by this workspace.</p>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <Icon name="refresh" size="xs" /> Refresh
        </Button>
      </div>
      {error && <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</div>}
      {loading ? (
        <div className="rounded-xl border border-border/60 p-5 text-sm text-muted-foreground">Loading compute resources…</div>
      ) : resources.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <Icon name="server" className="mx-auto mb-2 text-muted-foreground" size="lg" />
          <p className="text-sm font-medium">No compute resources yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Resources will appear here when compute provisioning or legacy-resource migration is enabled for this workspace.</p>
        </div>
      ) : (
        <div className="grid gap-3">
          {resources.map((resource) => (
            <article key={resource.id} className="surface-raised grid gap-3 rounded-xl border border-border/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Icon name={resource.kind === "node" ? "server" : resource.kind === "cluster" ? "layers" : "container"} className="text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{resource.name}</p>
                    <p className="text-xs capitalize text-muted-foreground">{resource.kind} · {resource.provider}{resource.region ? ` · ${resource.region}` : ""}</p>
                  </div>
                </div>
                <span className={`rounded-full border px-2 py-1 text-xs capitalize ${statusStyles[resource.status]}`}>{resource.status}</span>
              </div>
              <div className="grid grid-cols-3 gap-3 border-t border-border/50 pt-3 text-xs">
                <div><p className="text-muted-foreground">CPU</p><p className="mt-1 font-medium">{capacity(resource.cpu, "vCPU")}</p></div>
                <div><p className="text-muted-foreground">Memory</p><p className="mt-1 font-medium">{capacity(resource.memoryMb, "MB")}</p></div>
                <div><p className="text-muted-foreground">Disk</p><p className="mt-1 font-medium">{capacity(resource.diskGb, "GB")}</p></div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
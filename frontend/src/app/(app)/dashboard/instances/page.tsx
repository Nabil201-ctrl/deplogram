"use client"

import * as React from "react"
import Link from "next/link"

import { cn } from "@/lib/utils"
import { formatDate, formatRelativeTime } from "@/lib/format"
import {
  useDeleteInstance,
  useInstanceRestart,
  useInstances,
  useInstanceStart,
  useInstanceStop,
  type Instance,
} from "@/features/instances/instances"
import { Page, PageHeader } from "@/components/app-shell/page"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"
import { notify, useConfirm } from "@/components/feedback"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { StatusDot, type StatusMotion, type StatusTone } from "@/components/shared/status-dot"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"

type Filter = "all" | "running" | "provisioning" | "stopped" | "issues"

function normalizeStatus(status?: string | null): string {
  return (status ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_")
}

function statusMeta(status?: string | null): {
  bucket: Exclude<Filter, "all">
  label: string
  tone: StatusTone
  motion: StatusMotion
} {
  const key = normalizeStatus(status)
  if (key === "RUNNING" || key === "ACTIVE") {
    return { bucket: "running", label: "Running", tone: "success", motion: "live" }
  }
  if (["CREATING", "BOOTING", "REBUILDING", "RESTARTING", "WAITLISTED", "PROVISIONING", "DELETING", "PENDING"].includes(key)) {
    return {
      bucket: "provisioning",
      label: key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
      tone: "progress",
      motion: "progress",
    }
  }
  if (key === "STOPPED" || key === "STOPPING") {
    return { bucket: "stopped", label: key === "STOPPING" ? "Stopping" : "Stopped", tone: "muted", motion: "still" }
  }
  if (["ERROR", "FAILED", "OFFLINE", "DOWN", "DEGRADED", "MAINTENANCE", "SUSPENDED", "PAUSED"].includes(key)) {
    return {
      bucket: "issues",
      label: key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
      tone: ["ERROR", "FAILED", "OFFLINE", "DOWN"].includes(key) ? "danger" : "muted",
      motion: ["ERROR", "FAILED", "OFFLINE", "DOWN"].includes(key) ? "alert" : "still",
    }
  }
  return {
    bucket: "stopped",
    label: status?.trim() || "Unknown",
    tone: "muted",
    motion: "still",
  }
}

function formatRam(mb?: number): string {
  if (!mb) return "—"
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB` : `${mb} MB`
}

function InstanceCard({
  instance,
  index,
  onAction,
  onDelete,
  busy,
}: {
  instance: Instance
  index: number
  onAction: (id: string, action: "start" | "stop" | "restart") => void
  onDelete: (instance: Instance) => void
  busy: boolean
}) {
  const resourceId = instance.deplogramResourceId ?? instance.id
  const href = `/dashboard/instances/${resourceId}`
  const meta = statusMeta(instance.status)
  const isRunning = meta.bucket === "running"
  const isStopped = meta.bucket === "stopped"
  const specs = instance.plan
    ? [
        instance.plan.cpu != null ? `${instance.plan.cpu} vCPU` : null,
        instance.plan.ramMb != null ? formatRam(instance.plan.ramMb) : null,
        instance.plan.storageGb != null ? `${instance.plan.storageGb} GB` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null

  return (
    <article
      className="surface-raised group/card relative flex animate-in flex-col overflow-hidden rounded-2xl duration-500 fade-in fill-mode-both slide-in-from-bottom-1 ease-out-expo motion-reduce:animate-none"
      style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
    >
      <div className="grid gap-4 p-4">
        <div className="flex items-start gap-3">
          <span className="surface-sunken flex size-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground">
            <Icon name="server" />
          </span>
          <div className="grid min-w-0 flex-1 gap-0.5">
            <h2 className="truncate font-mono text-[0.9rem] font-medium">
              <Link
                href={href}
                className="outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring/60"
              >
                {instance.hostname || instance.id}
              </Link>
            </h2>
            <p className="truncate font-mono text-xs text-muted-foreground">{instance.image || "Linux server"}</p>
          </div>
          <span className="surface-sunken inline-flex shrink-0 items-center gap-1.5 rounded-full py-1 pr-2.5 pl-2 text-xs">
            <StatusDot tone={meta.tone} motion={meta.motion} size="sm" />
            <span className="font-medium">{meta.label}</span>
          </span>
          <div className="relative z-10 -mr-1">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${instance.hostname || instance.id}`} disabled={busy} />
                }
              >
                <Icon name="more" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem render={<Link href={href} />}>
                  <Icon name="server" /> Open instance
                </DropdownMenuItem>
                {isRunning && (
                  <DropdownMenuItem render={<Link href={`/dashboard/projects?deployTo=${resourceId}`} />}>
                    <Icon name="rocket" /> Deploy app
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                {!isRunning && (
                  <DropdownMenuItem onClick={() => onAction(resourceId, "start")}>
                    <Icon name="play" /> Start
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => onAction(resourceId, "restart")} disabled={isStopped}>
                  <Icon name="refresh" /> Restart
                </DropdownMenuItem>
                {isRunning && (
                  <DropdownMenuItem onClick={() => onAction(resourceId, "stop")}>
                    <Icon name="minus" /> Stop
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => onDelete({ ...instance, id: resourceId })}>
                  <Icon name="trash" /> Delete instance
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="flex items-end justify-between gap-3">
          <div className="grid min-w-0 gap-1">
            <span className="text-[0.6875rem] tracking-wide text-muted-foreground uppercase">Address</span>
            <div className="relative z-10 flex min-w-0 items-center gap-1.5">
              <span className="truncate font-mono text-sm tabular-nums">{instance.ip || "Assigning IP…"}</span>
              {instance.ip && <CopyButton value={instance.ip} label="" />}
            </div>
          </div>
          {specs && <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{specs}</span>}
        </div>
      </div>

      <div className="surface-band mt-auto flex items-center gap-2.5 border-t border-border/50 px-4 py-2.5 font-mono text-[0.6875rem] text-muted-foreground">
        <span className="truncate">{instance.plan?.name || instance.plan?.slug || "Standard"}</span>
        {instance.region && (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0">{instance.region}</span>
          </>
        )}
        <span className="ml-auto shrink-0 font-sans" title={instance.createdAt ? formatDate(instance.createdAt.slice(0, 10)) : undefined}>
          {instance.createdAt ? formatRelativeTime(instance.createdAt) : "—"}
        </span>
      </div>
    </article>
  )
}

function CardSkeleton() {
  return (
    <div className="surface-raised grid gap-4 rounded-2xl p-4">
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-xl" />
        <div className="grid flex-1 gap-1.5">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-24" />
        </div>
      </div>
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-3 w-full" />
    </div>
  )
}

export default function InstancesPage() {
  const { data, isPending, error, refetch } = useInstances()
  const startInstance = useInstanceStart()
  const stopInstance = useInstanceStop()
  const restartInstance = useInstanceRestart()
  const deleteInstance = useDeleteInstance()
  const confirm = useConfirm()

  const instances: Instance[] = data?.items ?? []
  const [filter, setFilter] = React.useState<Filter>("all")
  const [query, setQuery] = React.useState("")
  const [sort, setSort] = React.useState<"created" | "name">("created")

  const busy = startInstance.isPending || stopInstance.isPending || restartInstance.isPending || deleteInstance.isPending

  const runAction = async (id: string, action: "start" | "stop" | "restart") => {
    try {
      if (action === "start") await startInstance.mutateAsync(id)
      if (action === "stop") await stopInstance.mutateAsync(id)
      if (action === "restart") await restartInstance.mutateAsync(id)
    } catch (caught) {
      notify.error(caught, { title: `Failed to ${action} instance.` })
    }
  }

  const requestDelete = (instance: Instance) => {
    const name = instance.hostname || instance.id
    void confirm({
      tone: "destructive",
      title: `Delete ${name}?`,
      description: "All data on this instance is erased immediately and cannot be recovered.",
      details: instance.ip ? <span className="font-mono">{instance.ip}</span> : undefined,
      confirmLabel: "Delete instance",
      action: async () => {
        await deleteInstance.mutateAsync(instance.id)
      },
    })
  }

  const matchesFilter = React.useCallback((instance: Instance, f: Filter) => {
    if (f === "all") return true
    return statusMeta(instance.status).bucket === f
  }, [])

  const shown = React.useMemo(() => {
    const needle = query.trim().toLowerCase()
    return instances
      .filter((i) => matchesFilter(i, filter))
      .filter(
        (i) =>
          !needle ||
          (i.hostname ?? "").toLowerCase().includes(needle) ||
          (i.ip ?? "").toLowerCase().includes(needle) ||
          (i.image ?? "").toLowerCase().includes(needle),
      )
      .sort((a, b) =>
        sort === "name"
          ? (a.hostname ?? a.id).localeCompare(b.hostname ?? b.id)
          : new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime(),
      )
  }, [instances, filter, query, sort, matchesFilter])

  const tabs: [Filter, string][] = [
    ["all", "All"],
    ["running", "Running"],
    ["provisioning", "Provisioning"],
    ["stopped", "Stopped"],
    ["issues", "Issues"],
  ]

  return (
    <Page width="wide">
      <PageHeader
        title="Instances"
        description="Virtual private servers in your workspace. Open one to inspect specs, connect over SSH, or deploy an app."
        actions={
          <Link href="/dashboard/instances/new" className={buttonVariants()}>
            <Icon name="plus" /> Create instance
          </Link>
        }
      />

      {error && !data ? (
        <ErrorState title="Instances didn't load." onRetry={() => refetch()} />
      ) : (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div role="tablist" aria-label="Filter instances" className="surface-sunken inline-flex h-9 max-w-full items-center gap-0.5 overflow-x-auto rounded-full p-1 text-sm [scrollbar-width:none]">
              {tabs.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={filter === id}
                  onClick={() => setFilter(id)}
                  className={cn(
                    "inline-flex h-full shrink-0 items-center rounded-full px-3.5 transition-colors",
                    filter === id ? "surface-raised text-foreground" : "border border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label} <span className="ml-1 text-muted-foreground tabular-nums">· {isPending ? "–" : instances.filter((i) => matchesFilter(i, id)).length}</span>
                </button>
              ))}
            </div>

            <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
              <label className="relative flex min-w-0 flex-1 items-center sm:w-60 sm:flex-initial">
                <Icon name="search" size="xs" className="pointer-events-none absolute left-3.5 text-muted-foreground" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search hostname or IP"
                  aria-label="Search instances"
                  className="surface-sunken h-9 w-full rounded-full pr-4 pl-9 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
                />
              </label>

              <Select value={sort} onValueChange={(value) => setSort((value as "created" | "name") || "created")}>
                <SelectTrigger className="w-36 shrink-0" aria-label="Sort instances">
                  <SelectValue>{sort === "created" ? "Newest first" : "Name A–Z"}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="created">Newest first</SelectItem>
                  <SelectItem value="name">Name A–Z</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {isPending ? (
            <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
              {Array.from({ length: 3 }, (_, i) => (
                <CardSkeleton key={i} />
              ))}
            </div>
          ) : instances.length === 0 ? (
            <EmptyState
              icon="server"
              title="No instances deployed yet."
              description="Provision a virtual private server and it appears here with its IP, status, and plan."
              actions={
                <Link href="/dashboard/instances/new" className={buttonVariants()}>
                  <Icon name="plus" /> Create instance
                </Link>
              }
            />
          ) : shown.length === 0 ? (
            <EmptyState variant="plain" size="compact" icon="search" title="No instances match." description="Try another status filter or search term." />
          ) : (
            <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
              {shown.map((instance, i) => (
                <InstanceCard
                  key={instance.id}
                  instance={instance}
                  index={i}
                  busy={busy}
                  onAction={(id, action) => void runAction(id, action)}
                  onDelete={requestDelete}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </Page>
  )
}

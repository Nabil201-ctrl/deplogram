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
import { StatusDot } from "@/components/shared/status-dot"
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
import { ResourceFilters, ResourceToolbar, ServerStack } from "@/features/infrastructure/components/resource-ui"
import { statusMeta, formatRam, type Filter } from "@/features/instances/presentation"

function InstanceCard({
  instance,
  index,
  compact,
  onAction,
  onDelete,
  busy,
}: {
  instance: Instance
  index: number
  compact: boolean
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
      className={cn("relative grid motion-safe:animate-in motion-safe:fade-in motion-safe:fill-mode-both motion-safe:duration-300 min-w-0 overflow-hidden rounded-2xl border border-border/75 bg-card shadow-sm transition-colors hover:border-foreground/25 focus-within:border-brand/60", compact && "rounded-xl")}
      style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
    >
      <div className={cn("grid min-w-0 grid-cols-1 items-center", compact && "xl:grid-cols-[1.3fr_1fr_1fr]")}>
        <div className={cn("flex min-w-0 items-center gap-2.5 px-4 py-3", !compact && "workspace-grid surface-band border-b border-border/60")}>
          {compact ? <Icon name="server" className="shrink-0 text-muted-foreground" /> : (
            <ServerStack active={isRunning || meta.bucket === "provisioning"} className="-ml-2 w-14 shrink-0" />
          )}
          <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
            <h2 className="truncate text-[0.95rem] font-medium tracking-tight">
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
                  <DropdownMenuItem render={<Link href="/dashboard/projects" />}>
                    <Icon name="folder" /> View projects
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                {!isRunning && meta.bucket !== "provisioning" && (
                  <DropdownMenuItem onClick={() => onAction(resourceId, "start")}>
                    <Icon name="play" /> Start
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => onAction(resourceId, "restart")} disabled={isStopped || meta.bucket === "provisioning"}>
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

        <div className={cn("grid min-w-0 gap-1 px-4 py-3", compact && "border-t border-border/50 xl:border-t-0 xl:border-l")}>
          <div className="grid min-w-0 gap-1">
            <div className="relative z-10 flex w-fit max-w-full min-w-0 items-center gap-1.5">
              <span className="truncate font-mono text-sm tabular-nums">{instance.ip || "Assigning IP…"}</span>
              {instance.ip && <CopyButton value={instance.ip} label="" />}
            </div>
          </div>
          {specs && <span className="text-xs text-muted-foreground tabular-nums">{specs}</span>}
        </div>
        <div className={cn("flex min-w-0 items-center gap-2 border-t border-border/50 px-4 py-3 text-xs text-muted-foreground", compact && "xl:border-t-0 xl:border-l")}>
          <span className="truncate">{instance.plan?.name || instance.plan?.slug || "Standard"}</span>
          {instance.region && (
            <>
              <span aria-hidden>·</span>
              <span className="truncate">{instance.region}</span>
            </>
          )}
          <span className="ml-auto shrink-0 font-sans" title={instance.createdAt ? formatDate(instance.createdAt.slice(0, 10)) : undefined}>
            {instance.createdAt ? formatRelativeTime(instance.createdAt) : "—"}
          </span>
        </div>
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
  const [compact, setCompact] = React.useState(false)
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
      confirmText: name,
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
          (i.region ?? "").toLowerCase().includes(needle) ||
          (i.image ?? "").toLowerCase().includes(needle),
      )
      .sort((a, b) =>
        sort === "name"
          ? (a.hostname ?? a.id).localeCompare(b.hostname ?? b.id)
          : new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime(),
      )
  }, [instances, filter, query, sort, matchesFilter])

  const tabs: [Filter, string][] = [
    ["all", "All instances"],
    ["running", "Running"],
    ["provisioning", "Provisioning"],
    ["stopped", "Stopped"],
    ["issues", "Issues"],
  ]

  return (
    <Page width="wide">
      <PageHeader
        title="Instances"
        description="Check server status, copy an address, or open an instance to review resource usage."
        actions={
          <Link href="/dashboard/instances/new" className={buttonVariants()}>
            <Icon name="plus" /> Create instance
          </Link>
        }
      />

      {error && !data ? (
        <ErrorState title="Instances didn't load." onRetry={() => refetch()} />
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-5">
          <ResourceFilters<Filter>
            label="Filter instances"
            items={tabs.map(([id, label]) => ({ id, label, count: data?.items.filter((item) => matchesFilter(item, id)).length }))}
            value={filter}
            onChange={setFilter}
          />
          <ResourceToolbar label="Search instances" placeholder="Search hostname, IP, region or image" value={query} onChange={setQuery}>
            <div className="flex w-full flex-wrap items-center justify-between gap-3 sm:w-auto">
              <Select value={sort} onValueChange={(value) => setSort((value as "created" | "name") || "created")}>
                <SelectTrigger className="w-36 shrink-0" aria-label="Sort instances">
                  <SelectValue>{sort === "created" ? "Newest first" : "Name A–Z"}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="created">Newest first</SelectItem>
                  <SelectItem value="name">Name A–Z</SelectItem>
                </SelectContent>
              </Select>
              <div className="surface-sunken flex rounded-full p-0.5" role="group" aria-label="Instance view">
                {(["grid", "list"] as const).map((view) => (
                  <button
                    key={view}
                    type="button"
                    aria-label={view === "grid" ? "Card view" : "List view"}
                    aria-pressed={compact === (view === "list")}
                    onClick={() => setCompact(view === "list")}
                    className="grid h-8 w-10 place-items-center rounded-full text-muted-foreground hover:text-foreground aria-pressed:bg-[var(--surface-raised)] aria-pressed:text-foreground aria-pressed:shadow-sm"
                  >
                    <Icon name={view} size="xs" />
                  </button>
                ))}
              </div>
            </div>
          </ResourceToolbar>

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
            <EmptyState variant="plain" size="compact" icon="search" title="No matching instances" actions={<Button variant="outline" onClick={() => { setQuery(""); setFilter("all") }}>Clear filters</Button>} />
          ) : (
            <div className={cn("grid min-w-0 grid-cols-1 gap-3", !compact && "sm:grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))]")}>
              {shown.map((instance, i) => (
                <InstanceCard
                  key={instance.id}
                  instance={instance}
                  index={i}
                  compact={compact}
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

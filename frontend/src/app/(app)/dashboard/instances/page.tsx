"use client"

import * as React from "react"
import { useMemo, useState } from "react"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { StatusDot } from "@/components/shared/status-dot"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { cn } from "@/lib/utils"
import { formatDate } from "@/lib/format"
import { useInstances, useInstanceStart, useInstanceStop, useInstanceRestart, useDeleteInstance, type Instance } from "@/features/instances/instances"
import { notify } from "@/components/feedback"

const STATUS_FILTERS = ["All", "Running", "Creating", "Degraded", "Stopped", "Error", "Suspended"] as const

function statusBucket(status: string): (typeof STATUS_FILTERS)[number] | "Other" {
  const key = status.trim().toUpperCase().replace(/[\s-]+/g, "_")
  if (key === "RUNNING" || key === "ACTIVE") return "Running"
  if (["CREATING", "BOOTING", "REBUILDING", "RESTARTING", "WAITLISTED", "PROVISIONING", "DELETING", "PENDING"].includes(key)) return "Creating"
  if (key === "DEGRADED" || key === "MAINTENANCE") return "Degraded"
  if (key === "STOPPED" || key === "STOPPING") return "Stopped"
  if (["ERROR", "FAILED", "OFFLINE", "DOWN"].includes(key)) return "Error"
  if (key === "SUSPENDED" || key === "PAUSED") return "Suspended"
  return "Other"
}

function statusTone(status: string): "success" | "progress" | "danger" | "muted" {
  const key = status.trim().toUpperCase()
  if (key === "RUNNING" || key === "ACTIVE") return "success"
  if (["CREATING", "BOOTING", "PROVISIONING", "DELETING"].includes(key)) return "progress"
  if (["ERROR", "FAILED", "OFFLINE", "DOWN"].includes(key)) return "danger"
  return "muted"
}

function statusMotion(status: string): "live" | "progress" | "still" {
  const key = status.trim().toUpperCase()
  if (key === "RUNNING" || key === "ACTIVE") return "live"
  if (["CREATING", "BOOTING", "PROVISIONING", "DELETING"].includes(key)) return "progress"
  return "still"
}

export default function InstancesPage() {
  const { data, isPending, error, refetch } = useInstances()
  const startInstance = useInstanceStart()
  const stopInstance = useInstanceStop()
  const restartInstance = useInstanceRestart()
  const deleteInstance = useDeleteInstance()

  const instances: Instance[] = data?.items ?? []
  const [status, setStatus] = useState<(typeof STATUS_FILTERS)[number]>("All")
  const [q, setQ] = useState("")
  const [sort, setSort] = useState<"created" | "name">("created")
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<"restart" | "stop" | "delete" | null>(null)

  const runAction = async (id: string, action: "start" | "stop" | "restart") => {
    try {
      if (action === "start") await startInstance.mutateAsync(id)
      if (action === "stop") await stopInstance.mutateAsync(id)
      if (action === "restart") await restartInstance.mutateAsync(id)
      notify.success(`Instance ${action} requested`)
      void refetch()
    } catch (err) {
      notify.error(err, { title: `Failed to ${action} instance.` })
    }
  }

  const runBulk = async () => {
    const targets = instances.filter((i) => selected.has(i.id))
    try {
      for (const i of targets) {
        if (bulk === "restart") await restartInstance.mutateAsync(i.id)
        if (bulk === "stop") await stopInstance.mutateAsync(i.id)
        if (bulk === "delete") await deleteInstance.mutateAsync(i.id)
      }
      notify.success(bulk === "delete" ? `Deleted ${targets.length} instance(s)` : `Action applied to ${targets.length} instance(s)`)
      void refetch()
    } catch (err) {
      notify.error(err, { title: "That bulk action didn't finish. Try again." })
    }
    setSelected(new Set())
    setBulk(null)
  }

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return instances
      .filter((i) => status === "All" ? true : statusBucket(i.status ?? "") === status)
      .filter(
        (i) =>
          !needle ||
          (i.hostname ?? "").toLowerCase().includes(needle) ||
          (i.ip ?? "").includes(needle),
      )
      .sort((a, b) => (sort === "name" ? (a.hostname ?? "").localeCompare(b.hostname ?? "") : new Date(b.createdAt ?? "").getTime() - new Date(a.createdAt ?? "").getTime()))
  }, [instances, status, q, sort])

  const allSelected = filtered.length > 0 && filtered.every((i) => selected.has(i.id))
  const toggleAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation()
    setSelected(allSelected ? new Set() : new Set(filtered.map((i) => i.id)))
  }
  const toggle = (e: React.ChangeEvent<HTMLInputElement>, id: string) => {
    e.stopPropagation()
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
  }

  return (
    <Page width="wide">
      <PageHeader
        title="Instances"
        description="Every virtual private server in your workspace. Open one to connect, inspect usage, or change its configuration."
        actions={
          <Link href="/dashboard/instances/new" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
            Create instance
          </Link>
        }
      />

      {isPending ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : error ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {error instanceof Error ? error.message : String(error)}
        </div>
      ) : instances.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center">
          <Icon name="server" className="mx-auto mb-2 text-muted-foreground" size="lg" />
          <p className="text-sm font-medium">No instances deployed</p>
          <p className="mt-1 text-sm text-muted-foreground">Create a server and it will appear here with its address, status, and plan.</p>
          <Link href="/dashboard/instances/new" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
            Create instance
          </Link>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-background px-3 sm:max-w-sm">
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search hostname or IP"
                aria-label="Search instances"
                className="w-full bg-transparent text-sm placeholder:text-muted-foreground focus:outline-none"
              />
            </div>

            <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-3">
              <span className="text-xs text-muted-foreground">Status</span>
              <Select
                value={status}
                onValueChange={(value) => setStatus(value as (typeof STATUS_FILTERS)[number])}
              >
                <SelectTrigger className="h-9 rounded-md border border-border bg-background px-3 font-normal">
                  <SelectValue>{status}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {STATUS_FILTERS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-3">
              <Select
                value={sort}
                onValueChange={(value) => setSort(value as "created" | "name")}
              >
                <SelectTrigger className="h-9 rounded-md border border-border bg-background px-3 font-normal">
                  <SelectValue>{sort === "created" ? "Newest first" : "Name A-Z"}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="created">Newest first</SelectItem>
                  <SelectItem value="name">Name A-Z</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {selected.size > 0 ? (
              <div className="flex items-center gap-2 sm:ml-auto">
                <span className="text-xs text-muted-foreground">{selected.size} selected</span>
                <Button size="xs" variant="outline" onClick={() => setBulk("restart")} disabled={restartInstance.isPending}>
                  Restart
                </Button>
                <Button size="xs" variant="outline" onClick={() => setBulk("stop")} disabled={stopInstance.isPending}>
                  Stop
                </Button>
                <button type="button" onClick={() => setBulk("delete")} disabled={deleteInstance.isPending} className="inline-flex h-8 items-center justify-center rounded-md border border-destructive/40 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10">
                  Delete
                </button>
              </div>
            ) : null}
          </div>

          {filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-center">
              <Icon name="search" className="mx-auto mb-2 text-muted-foreground" size="lg" />
              <p className="text-sm font-medium">No matching instances</p>
              <p className="mt-1 text-sm text-muted-foreground">Try a different search term or status filter.</p>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((i) => {
                const isSelected = selected.has(i.id)
                return (
                  <div
                    key={i.id}
                    className={cn(
                      "rounded-lg border p-4 flex flex-col gap-3",
                      isSelected ? "ring-2 ring-offset-1 ring-brand bg-brand/5" : "border-border bg-card hover:bg-muted/40 transition-colors",
                    )}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <Link href={`/dashboard/instances/${i.id}`} className="block">
                          <span className="block truncate font-mono text-[13px] font-medium text-foreground hover:text-brand">{i.hostname || "—"}</span>
                          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{i.image || "—"}</span>
                        </Link>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button size="xs" variant="outline" onClick={() => runAction(i.id, "start")} disabled={startInstance.isPending}>
                          <Icon name="play" size="xs" />
                        </Button>
                        <Button size="xs" variant="outline" onClick={() => runAction(i.id, "stop")} disabled={stopInstance.isPending}>
                          <Icon name="minus" size="xs" />
                        </Button>
                        <Button size="xs" variant="outline" onClick={() => runAction(i.id, "restart")} disabled={restartInstance.isPending}>
                          <Icon name="refresh" size="xs" />
                        </Button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <StatusDot tone={statusTone(i.status ?? "")} motion={statusMotion(i.status ?? "")} />
                        <span className="text-muted-foreground truncate capitalize">{i.status ?? ""}</span>
                      </div>
                      <span className="truncate text-muted-foreground">{i.ip ?? "—"}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span className="truncate">{i.plan?.name || i.plan?.slug || "—"}</span>
                      <span>{i.createdAt ? formatDate(i.createdAt) : "—"}</span>
                    </div>
                    <div className="mt-auto flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${i.hostname}`}
                        checked={isSelected}
                        onChange={(e) => toggle(e, i.id)}
                        className="h-4 w-4 cursor-pointer accent-brand"
                      />
                      {(i.status ?? "").toUpperCase() === "RUNNING" && (
                        <Link href={`/dashboard/projects?deployTo=${i.id}`} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-brand underline underline-offset-4">
                          Deploy app
                        </Link>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {bulk !== null && (
            <div className="rounded-lg border border-brand/40 bg-brand/5 p-4 mt-6">
              <p className="text-sm font-medium text-foreground">
                {bulk === "delete" ? `Delete ${selected.size} instance${selected.size === 1 ? "" : "s"}?` : bulk === "stop" ? `Stop ${selected.size} instance${selected.size === 1 ? "" : "s"}?` : `Restart ${selected.size} instance${selected.size === 1 ? "" : "s"}?`}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {bulk === "delete" ? "All data on the selected instances is erased immediately and cannot be recovered." : bulk === "stop" ? "Selected instances will be stopped. You can start them again later." : "Running instances will restart; stopped ones will be brought back up."}
              </p>
              <div className="mt-3 flex items-center gap-2">
                <Button size="xs" variant="default" onClick={runBulk} disabled={restartInstance.isPending || stopInstance.isPending || deleteInstance.isPending}>
                  {bulk === "delete" ? "Delete" : bulk === "stop" ? "Stop" : "Restart"}
                </Button>
                <Button size="xs" variant="outline" onClick={() => setBulk(null)}>Cancel</Button>
              </div>
            </div>
          )}
        </>
      )}
    </Page>
  )
}

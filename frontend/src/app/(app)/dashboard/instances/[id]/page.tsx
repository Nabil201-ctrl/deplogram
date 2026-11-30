"use client"

import * as React from "react"
import { useParams } from "next/navigation"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { StatusDot } from "@/components/shared/status-dot"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { cn } from "@/lib/utils"
import { formatDate, formatRelativeTime } from "@/lib/format"
import { useInstance, type Instance } from "@/features/instances/instances"
import { useInstanceStart, useInstanceStop, useInstanceRestart, useDeleteInstance } from "@/features/instances/instances"
import { notify } from "@/components/feedback"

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

export default function InstanceDetailPage() {
  const { id } = useParams<{ id: string }>()
  const detail = useInstance(id ?? "")
  const startInstance = useInstanceStart()
  const stopInstance = useInstanceStop()
  const restartInstance = useInstanceRestart()
  const deleteInstance = useDeleteInstance()

  const [busyId, setBusyId] = React.useState<string | null>(null)

  const instance = detail.data
  if (!instance && !detail.isPending) {
    return (
      <Page width="wide">
        <PageHeader back={{ label: "Back to instances", href: "/dashboard/instances" }} title="Instance" />
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          Couldn't load instance.
        </div>
      </Page>
    )
  }

  if (!instance) {
    return (
      <Page width="wide">
        <PageHeader back={{ label: "Back to instances", href: "/dashboard/instances" }} title={<Skeleton className="h-8 w-56" />} description={<Skeleton className="h-4 w-72" />} />
        <Skeleton className="h-48 w-full" />
      </Page>
    )
  }

  const status = instance.status.toLowerCase()
  const running = status === "running"
  const cpu = instance.usage?.cpu ?? 0
  const ram = instance.usage?.ram ?? 0
  const disk = instance.usage?.disk ?? 0

  const runAction = async (action: "start" | "stop" | "restart") => {
    setBusyId(id)
    try {
      if (action === "start") await startInstance.mutateAsync(id)
      if (action === "stop") await stopInstance.mutateAsync(id)
      if (action === "restart") await restartInstance.mutateAsync(id)
      notify.success(action === "restart" ? "Restart requested" : action === "start" ? "Instance starting" : "Instance stopping")
    } catch (error) {
      notify.error(error, { title: `We couldn't ${action} this instance.` })
    } finally {
      setBusyId(null)
    }
  }

  const remove = async () => {
    if (!window.confirm(`Delete instance ${instance.hostname || instance.id}? This cannot be undone.`)) return
    setBusyId(id)
    try {
      await deleteInstance.mutateAsync(id)
      notify.success("Instance deletion queued")
    } catch (error) {
      notify.error(error, { title: "We couldn't delete this instance." })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="grid gap-6">
      <section className="relative overflow-hidden rounded-3xl border border-border/70 bg-card">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-40 mask-fade-edges" />
        <div className="relative grid gap-8 p-6 sm:p-8">
          <div className="grid min-w-0 content-start gap-5">
            <div className="grid gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                <h1 className="truncate text-2xl font-semibold tracking-[-0.02em]">{instance.hostname || instance.id}</h1>
                <p className="surface-sunken flex items-center gap-2 rounded-full py-1 pr-3 pl-2.5 text-xs">
                  <StatusDot tone={statusTone(instance.status)} motion={statusMotion(instance.status)} />
                  <span className="font-medium capitalize">{instance.status}</span>
                </p>
              </div>
              {instance.ip && (
                <a href={`https://${instance.ip}`} target="_blank" rel="noreferrer" className="group flex w-fit items-center gap-1.5 font-mono text-sm text-muted-foreground transition-colors hover:text-foreground">
                  https://<span className="text-foreground">{instance.ip}</span>
                  <Icon name="external-link" size="sm" className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </a>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[{
                icon: "server",
                text: instance.image || "Compute instance",
              }, {
                icon: "git-branch",
                text: instance.plan?.name || instance.plan?.slug || "—",
              }, {
                icon: "folder-plus",
                text: instance.id,
              }].map((chip) => (
                <span key={chip.icon} className="surface-sunken flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-mono text-xs text-muted-foreground">
                  <Icon name={chip.icon as any} size="xs" />
                  {chip.text}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="xs" variant="outline" disabled={busyId !== null || !running} loading={busyId === id} onClick={() => void runAction("start")}>
                <Icon name="play" size="xs" /> Start
              </Button>
              <Button size="xs" variant="outline" disabled={busyId !== null || !running} loading={busyId === id} onClick={() => void runAction("stop")}>
                <Icon name="minus" size="xs" /> Stop
              </Button>
              <Button size="xs" variant="outline" disabled={busyId !== null || !running} loading={busyId === id} onClick={() => void runAction("restart")}>
                <Icon name="refresh" size="xs" /> Restart
              </Button>
              <Button size="xs" variant="destructive" disabled={busyId !== null} loading={busyId === id} onClick={remove}>
                <Icon name="trash" size="xs" /> Delete
              </Button>
            </div>
          </div>
        </div>
      </section>

      <section className="grid gap-3">
        <div className="flex items-end justify-between">
          <h2 className="text-sm font-medium">Vitals · 24h</h2>
          <Button size="sm" variant="outline" onClick={() => void detail.refetch()}>
            <Icon name="arrow-right" size="xs" /> Refresh
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="surface-raised grid gap-2 rounded-xl p-3.5">
            <span className="text-xs text-muted-foreground">CPU</span>
            <span className="font-mono text-2xl tracking-tight tabular-nums">{cpu.toFixed(1)}%</span>
          </div>
          <div className="surface-raised grid gap-2 rounded-xl p-3.5">
            <span className="text-xs text-muted-foreground">RAM</span>
            <span className="font-mono text-2xl tracking-tight tabular-nums">{ram} MB</span>
          </div>
          <div className="surface-raised grid gap-2 rounded-xl p-3.5">
            <span className="text-xs text-muted-foreground">Disk</span>
            <span className="font-mono text-2xl tracking-tight tabular-nums">{disk} GB</span>
          </div>
          <div className="surface-raised grid gap-2 rounded-xl p-3.5">
            <span className="text-xs text-muted-foreground">Status</span>
            <span className="font-mono text-2xl tracking-tight tabular-nums">{status.charAt(0).toUpperCase() + status.slice(1)}</span>
          </div>
        </div>
      </section>

      <section className="grid gap-3">
        <div className="grid gap-1">
          <h3 className="text-sm font-medium">Details</h3>
          <p className="text-sm text-muted-foreground">Instance configuration and provisioning information.</p>
        </div>
        <div className="grid gap-2 rounded-xl border border-border/60 p-4 sm:grid-cols-3">
          <div>
            <span className="text-muted-foreground text-xs">Instance ID</span>
            <p className="mt-1 break-all font-mono text-xs">{instance.id}</p>
          </div>
          <div>
            <span className="text-muted-foreground text-xs">Hostname</span>
            <p className="mt-1 font-medium text-xs">{instance.hostname || "Not assigned"}</p>
          </div>
          <div>
            <span className="text-muted-foreground text-xs">Image</span>
            <p className="mt-1 font-medium text-xs">{instance.image || "—"}</p>
          </div>
          <div>
            <span className="text-muted-foreground text-xs">Public IP</span>
            <p className="mt-1 font-medium text-xs">{instance.ip || "Pending"}</p>
          </div>
          <div>
            <span className="text-muted-foreground text-xs">Plan</span>
            <p className="mt-1 font-medium text-xs">{instance.plan?.name || instance.plan?.slug || "—"}</p>
          </div>
          <div>
            <span className="text-muted-foreground text-xs">Usage snapshot</span>
            <p className="mt-1 font-medium text-xs">
              {instance.usage ? `CPU ${instance.usage.cpu}% · RAM ${instance.usage.ram} MB · Disk ${instance.usage.disk} GB` : "No samples yet"}
            </p>
          </div>
        </div>
      </section>
    </div>
  )
}

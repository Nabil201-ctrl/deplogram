"use client"

import * as React from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"

import { cn } from "@/lib/utils"
import { formatDate, formatRelativeTime } from "@/lib/format"
import {
  useDeleteInstance,
  useInstance,
  useInstanceRestart,
  useInstanceStart,
  useInstanceStop,
} from "@/features/instances/instances"
import { Page, PageHeader } from "@/components/app-shell/page"
import { ErrorState } from "@/components/app-shell/error-state"
import { notify, useConfirm } from "@/components/feedback"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { SettingRow, SettingsTable } from "@/components/shared/settings-table"
import { StatusDot, type StatusMotion, type StatusTone } from "@/components/shared/status-dot"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

function statusMeta(status?: string | null): {
  label: string
  tone: StatusTone
  motion: StatusMotion
  isRunning: boolean
  isStopped: boolean
} {
  const key = (status ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_")
  if (key === "RUNNING" || key === "ACTIVE") {
    return { label: "Running", tone: "success", motion: "live", isRunning: true, isStopped: false }
  }
  if (["CREATING", "BOOTING", "REBUILDING", "RESTARTING", "WAITLISTED", "PROVISIONING", "DELETING", "PENDING"].includes(key)) {
    return {
      label: key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
      tone: "progress",
      motion: "progress",
      isRunning: false,
      isStopped: false,
    }
  }
  if (["ERROR", "FAILED", "OFFLINE", "DOWN"].includes(key)) {
    return {
      label: key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
      tone: "danger",
      motion: "alert",
      isRunning: false,
      isStopped: true,
    }
  }
  return {
    label: status?.trim() || "Stopped",
    tone: "muted",
    motion: "still",
    isRunning: false,
    isStopped: true,
  }
}

function formatRam(mb?: number): string {
  if (!mb) return "—"
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB` : `${mb} MB`
}

function UsageTile({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="surface-raised grid gap-1.5 rounded-xl p-3.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-mono text-xl tracking-tight tabular-nums text-foreground">
        {value}
        {unit && <span className="ml-1 text-xs text-muted-foreground">{unit}</span>}
      </span>
    </div>
  )
}

export default function InstanceDetailPage() {
  const params = useParams<{ id: string }>()
  const router = useRouter()
  const id = params.id ?? ""

  const query = useInstance(id)
  const startInstance = useInstanceStart()
  const stopInstance = useInstanceStop()
  const restartInstance = useInstanceRestart()
  const deleteInstance = useDeleteInstance()
  const confirm = useConfirm()

  if (query.isPending) {
    return (
      <Page width="wide">
        <PageHeader back={{ label: "Instances", href: "/dashboard/instances" }} title="Instance" />
        <Skeleton className="h-56 rounded-3xl" />
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-52 rounded-2xl" />
          <Skeleton className="h-52 rounded-2xl" />
        </div>
      </Page>
    )
  }

  if (query.error || !query.data) {
    return (
      <Page width="wide">
        <PageHeader back={{ label: "Instances", href: "/dashboard/instances" }} title="Instance" />
        <ErrorState title="We couldn't load this instance." onRetry={() => query.refetch()} />
      </Page>
    )
  }

  const instance = query.data
  const resourceId = instance.deplogramResourceId ?? instance.id
  const meta = statusMeta(instance.status)
  const busy = startInstance.isPending || stopInstance.isPending || restartInstance.isPending || deleteInstance.isPending
  const sshCommand = instance.ip ? `ssh root@${instance.ip}` : null
  const hasUsage =
    instance.usage &&
    (instance.usage.cpu != null ||
      instance.usage.ram != null ||
      instance.usage.disk != null ||
      instance.usage.bandwidth != null)

  const runAction = async (action: "start" | "stop" | "restart") => {
    try {
      if (action === "start") await startInstance.mutateAsync(resourceId)
      if (action === "stop") await stopInstance.mutateAsync(resourceId)
      if (action === "restart") await restartInstance.mutateAsync(resourceId)
    } catch (caught) {
      notify.error(caught, { title: `Failed to ${action} instance.` })
    }
  }

  const requestDelete = () => {
    const name = instance.hostname || instance.id
    void confirm({
      tone: "destructive",
      title: `Delete ${name}?`,
      description: "All data on this server is erased immediately and cannot be recovered.",
      confirmText: name,
      confirmLabel: "Delete instance",
      action: async () => {
        await deleteInstance.mutateAsync(resourceId)
        router.replace("/dashboard/instances")
      },
    })
  }

  return (
    <Page width="wide">
      <div className="grid gap-6">
        <div className="flex items-center">
          <Link
            href="/dashboard/instances"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <Icon name="arrow-left" size="xs" /> Instances
          </Link>
        </div>

        {/* Stage hero */}
        <section aria-label={instance.hostname || instance.id} className="relative overflow-hidden rounded-3xl border border-border/70 bg-card">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-40 mask-fade-edges" />
          <div aria-hidden className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-foreground/25 to-transparent" />

          <div className="relative grid gap-8 p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-end">
            <div className="grid min-w-0 content-start gap-5">
              <div className="grid gap-1.5">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                  <h1 className="truncate font-mono text-2xl font-semibold tracking-[-0.02em] sm:text-[1.75rem]">
                    {instance.hostname || instance.id}
                  </h1>
                  <p className="surface-sunken flex items-center gap-2 rounded-full py-1 pr-3 pl-2.5 text-xs">
                    <StatusDot tone={meta.tone} motion={meta.motion} />
                    <span className="font-medium">{meta.label}</span>
                    {instance.createdAt && <span className="font-mono text-muted-foreground">{formatRelativeTime(instance.createdAt)}</span>}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 font-mono text-sm text-muted-foreground">
                  <span>{instance.ip || "IP address pending…"}</span>
                  {instance.ip && <CopyButton value={instance.ip} label="Copy IP" />}
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  { icon: "server" as const, text: instance.plan?.name || instance.plan?.slug || "Standard plan" },
                  { icon: "layers" as const, text: instance.image || "Linux" },
                  ...(instance.region ? [{ icon: "network" as const, text: instance.region }] : []),
                ].map((chip) => (
                  <span key={chip.text} className="surface-sunken flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-mono text-xs text-muted-foreground">
                    <Icon name={chip.icon} size="xs" />
                    {chip.text}
                  </span>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {meta.isRunning ? (
                  <Link href={`/dashboard/projects?deployTo=${instance.id}`} className={buttonVariants()}>
                    <Icon name="rocket" /> Deploy app
                  </Link>
                ) : (
                  <Button loading={startInstance.isPending} disabled={busy} onClick={() => void runAction("start")}>
                    <Icon name="play" /> Start instance
                  </Button>
                )}

                <Button variant="outline" loading={restartInstance.isPending} disabled={busy || meta.isStopped} onClick={() => void runAction("restart")}>
                  <Icon name="refresh" /> Restart
                </Button>

                {meta.isRunning && (
                  <Button variant="outline" loading={stopInstance.isPending} disabled={busy} onClick={() => void runAction("stop")}>
                    <Icon name="minus" /> Stop
                  </Button>
                )}
              </div>
            </div>

            <div className="surface-raised grid content-start gap-3 rounded-2xl p-4">
              <span className="text-[0.6875rem] font-medium tracking-[0.08em] text-muted-foreground uppercase">SSH access</span>
              {sshCommand ? (
                <div className="surface-sunken flex items-center gap-2 rounded-xl py-2 pr-1.5 pl-3">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{sshCommand}</code>
                  <CopyButton value={sshCommand} />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">SSH address appears once provisioning finishes.</p>
              )}
              <dl className="surface-sunken grid grid-cols-3 divide-x divide-border/50 rounded-xl text-xs">
                <div className="grid gap-0.5 px-2.5 py-2">
                  <dt className="text-muted-foreground">CPU</dt>
                  <dd className="font-mono font-medium tabular-nums">{instance.plan?.cpu != null ? `${instance.plan.cpu}` : "—"}</dd>
                </div>
                <div className="grid gap-0.5 px-2.5 py-2">
                  <dt className="text-muted-foreground">RAM</dt>
                  <dd className="font-mono font-medium tabular-nums">{formatRam(instance.plan?.ramMb)}</dd>
                </div>
                <div className="grid gap-0.5 px-2.5 py-2">
                  <dt className="text-muted-foreground">Disk</dt>
                  <dd className="font-mono font-medium tabular-nums">{instance.plan?.storageGb != null ? `${instance.plan.storageGb} GB` : "—"}</dd>
                </div>
              </dl>
            </div>
          </div>
        </section>

        {/* Telemetry & Details */}
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <section className="grid content-start gap-3 rounded-2xl border border-border/70 bg-card p-4">
            <h2 className="text-sm font-medium">Resource usage</h2>
            {hasUsage ? (
              <div className="grid grid-cols-2 gap-2.5">
                <UsageTile label="CPU" value={instance.usage?.cpu != null ? String(Math.round(instance.usage.cpu)) : "—"} unit={instance.usage?.cpu != null ? "%" : undefined} />
                <UsageTile label="Memory" value={instance.usage?.ram != null ? String(Math.round(instance.usage.ram)) : "—"} unit={instance.usage?.ram != null ? "%" : undefined} />
                <UsageTile label="Disk" value={instance.usage?.disk != null ? String(Math.round(instance.usage.disk)) : "—"} unit={instance.usage?.disk != null ? "%" : undefined} />
                <UsageTile label="Bandwidth" value={instance.usage?.bandwidth != null ? String(Math.round(instance.usage.bandwidth)) : "—"} unit={instance.usage?.bandwidth != null ? "MB" : undefined} />
              </div>
            ) : (
              <div className="surface-sunken grid gap-1 rounded-xl p-4 text-xs text-muted-foreground">
                <p className="font-medium text-foreground">No telemetry samples yet</p>
                <p>Live CPU, memory, and disk usage appear once the instance reports its first heartbeat.</p>
              </div>
            )}
          </section>

          <section className="grid content-start gap-3 rounded-2xl border border-border/70 bg-card p-4">
            <h2 className="text-sm font-medium">Specifications</h2>
            <SettingsTable>
              <SettingRow label="Instance ID" aside={<CopyButton value={instance.id} />}>
                <span className="truncate px-2 font-mono text-[0.8125rem]">{instance.id}</span>
              </SettingRow>
              <SettingRow label="Hostname">
                <span className="truncate px-2 font-mono text-[0.8125rem]">{instance.hostname || "—"}</span>
              </SettingRow>
              <SettingRow label="IPv4 address" aside={instance.ip ? <CopyButton value={instance.ip} /> : undefined}>
                <span className="truncate px-2 font-mono text-[0.8125rem]">{instance.ip || "—"}</span>
              </SettingRow>
              <SettingRow label="Image">
                <span className="truncate px-2 font-mono text-[0.8125rem]">{instance.image || "—"}</span>
              </SettingRow>
              <SettingRow label="Plan">
                <span className="truncate px-2 text-sm">{instance.plan?.name || instance.plan?.slug || "—"}</span>
              </SettingRow>
              <SettingRow label="Region">
                <span className="truncate px-2 font-mono text-[0.8125rem]">{instance.region || "—"}</span>
              </SettingRow>
              <SettingRow label="Created">
                <span className="truncate px-2 text-sm text-muted-foreground">
                  {instance.createdAt ? `${formatDate(instance.createdAt.slice(0, 10))} (${formatRelativeTime(instance.createdAt)})` : "—"}
                </span>
              </SettingRow>
            </SettingsTable>
          </section>
        </div>

        {/* Danger zone */}
        <section className="grid gap-2.5">
          <h2 className="text-sm font-medium">Danger zone</h2>
          <div className={cn("surface-raised flex flex-wrap items-center gap-4 rounded-2xl border-destructive/30 px-4 py-3.5")}>
            <div className="grid min-w-0 flex-1 gap-0.5">
              <p className="text-sm font-medium">Delete this instance</p>
              <p className="text-xs text-muted-foreground">Immediately erases the server and all data on its disk. This can&apos;t be undone.</p>
            </div>
            <Button type="button" variant="destructive" loading={deleteInstance.isPending} disabled={busy} onClick={requestDelete}>
              Delete instance…
            </Button>
          </div>
        </section>
      </div>
    </Page>
  )
}

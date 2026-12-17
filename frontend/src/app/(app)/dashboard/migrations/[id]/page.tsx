"use client"

import * as React from "react"
import Link from "next/link"
import { useParams } from "next/navigation"

import { cn } from "@/lib/utils"
import { formatRelativeTime } from "@/lib/format"
import { useInstances, type Instance } from "@/features/instances/instances"
import {
  useApproveMigration,
  useAssessMigration,
  useConfirmMigrationHostKey,
  useCutoverMigration,
  useDiscoverMigration,
  useExecuteMigration,
  useMigration,
  useMigrationLogs,
  useMigrationManifest,
  useResumeMigration,
  useVerifyMigration,
  type CompatibilityReport,
  type Migration,
  type MigrationManifest,
} from "@/features/migrations/migrations"
import { Page, PageHeader } from "@/components/app-shell/page"
import { ErrorState } from "@/components/app-shell/error-state"
import { Callout, notify } from "@/components/feedback"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { StatusDot, type StatusMotion, type StatusTone } from "@/components/shared/status-dot"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"

const ACTIVE = new Set(["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"])

const PHASES = [
  { id: "discover", label: "Discover" },
  { id: "assess", label: "Assess" },
  { id: "migrate", label: "Migrate" },
  { id: "verify", label: "Verify" },
  { id: "cutover", label: "Cut over" },
] as const

function phaseIndex(status: Migration["status"]): number {
  switch (status) {
    case "DRAFT":
    case "DISCOVERING":
      return 0
    case "DISCOVERED":
    case "ASSESSING":
      return 1
    case "ASSESSED":
    case "AWAITING_APPROVAL":
    case "QUEUED":
    case "RUNNING":
      return 2
    case "AWAITING_VERIFICATION":
      return 3
    case "CUTOVER_PENDING":
      return 4
    case "COMPLETED":
      return 5
    default:
      return 0
  }
}

function label(value: string): string {
  return value.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())
}

function formatDateTime(value?: string | null): string {
  if (!value) return "—"
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })
}

function statusTone(status: string): StatusTone {
  const key = status.trim().toUpperCase()
  if (key === "COMPLETED") return "success"
  if (["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"].includes(key)) return "progress"
  if (["FAILED", "ERROR"].includes(key)) return "danger"
  return "muted"
}

function statusMotion(status: string): StatusMotion {
  const key = status.trim().toUpperCase()
  if (key === "COMPLETED") return "live"
  if (["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"].includes(key)) return "progress"
  if (["FAILED", "ERROR"].includes(key)) return "alert"
  return "still"
}

function compatibilityStyle(value: string): { text: string; tone: StatusTone } {
  if (value === "READY") return { text: "text-success", tone: "success" }
  if (value === "REQUIRES_INPUT") return { text: "text-brand-ink", tone: "progress" }
  return { text: "text-destructive", tone: "danger" }
}

function PhaseRail({ status }: { status: Migration["status"] }) {
  const current = status === "FAILED" ? -1 : phaseIndex(status)
  return (
    <ol aria-label="Migration steps" className="surface-band grid grid-cols-5 border-t border-border/60">
      {PHASES.map((phase, index) => {
        const done = index < current
        const active = index === current && status !== "COMPLETED"
        return (
          <li key={phase.id} aria-current={active ? "step" : undefined} className={cn(
            "flex min-w-0 flex-col items-center gap-2 border-r border-border/60 px-0.5 py-4 text-[0.6875rem] last:border-r-0 sm:flex-row sm:justify-center sm:text-sm",
            active && "workspace-grid bg-brand/5 shadow-[inset_0_2px_var(--brand)]"
          )}>
            <span
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full font-mono text-[0.6875rem] tabular-nums",
                done
                  ? "bg-success/15 text-success"
                  : active
                    ? "bg-brand/15 text-brand-ink ring-1 ring-brand/40"
                    : "surface-band text-muted-foreground",
              )}
            >
              {done ? <Icon name="check" size="xs" /> : index + 1}
            </span>
            <span className={cn("truncate", done || active ? "font-medium text-foreground" : "text-muted-foreground")}>
              {phase.label}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export default function MigrationDetailPage() {
  const params = useParams<{ id: string }>()
  const id = params.id ?? ""
  const detail = useMigration(id)
  const manifestQuery = useMigrationManifest(id, Boolean(detail.data))
  const logsQuery = useMigrationLogs(id)

  const discover = useDiscoverMigration(id)
  const confirmHostKey = useConfirmMigrationHostKey(id)
  const assess = useAssessMigration(id)
  const approve = useApproveMigration(id)
  const execute = useExecuteMigration(id)
  const resume = useResumeMigration(id)
  const verify = useVerifyMigration(id)
  const cutover = useCutoverMigration(id)

  const [destinationId, setDestinationId] = React.useState("")
  const [selectedApps, setSelectedApps] = React.useState<Set<string>>(new Set())
  const [selectedDbs, setSelectedDbs] = React.useState<Set<string>>(new Set())
  const [confirmPlan, setConfirmPlan] = React.useState(false)
  const [verified, setVerified] = React.useState(false)
  const [verifyNotes, setVerifyNotes] = React.useState("")
  const [dnsChanged, setDnsChanged] = React.useState(false)
  const [confirmCutover, setConfirmCutover] = React.useState(false)

  const migration = detail.data
  const manifest = manifestQuery.data as MigrationManifest | undefined
  const report = manifest?.compatibility as CompatibilityReport | null | undefined
  const instancesData = useInstances()
  const runningInstances = React.useMemo(
    () =>
      (instancesData.data?.items ?? []).filter((instance: Instance) =>
        ["RUNNING", "ACTIVE"].includes((instance.status ?? "").trim().toUpperCase()),
      ),
    [instancesData.data],
  )

  React.useEffect(() => {
    if (!migration) return
    if (!destinationId && migration.destinationInstanceId) setDestinationId(migration.destinationInstanceId)
  }, [migration, destinationId])

  React.useEffect(() => {
    if (!report) return
    setSelectedApps(new Set(report.applications.filter((a) => a.compatibility === "READY").map((a) => a.applicationId)))
    setSelectedDbs(new Set(report.databases.filter((d) => d.compatibility === "READY").map((d) => d.databaseId)))
  }, [report])

  if (detail.isPending) {
    return (
      <Page width="wide">
        <PageHeader back={{ label: "Migrations", href: "/dashboard/migrations" }} title="Migration" />
        <Skeleton className="h-52 rounded-3xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </Page>
    )
  }

  if (detail.error || !migration) {
    return (
      <Page width="wide">
        <PageHeader back={{ label: "Migrations", href: "/dashboard/migrations" }} title="Migration" />
        <ErrorState title="We couldn't load this migration." onRetry={() => detail.refetch()} />
      </Page>
    )
  }

  const toggle = (set: Set<string>, value: string, apply: (next: Set<string>) => void) => {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    apply(next)
  }

  const run = async (fn: () => Promise<unknown>, success: string) => {
    try {
      await fn()
      notify.success(success)
      void detail.refetch()
      void manifestQuery.refetch()
    } catch (caught) {
      notify.error(caught instanceof Error ? caught : new Error(String(caught)), {
        title: "That migration action didn't complete.",
      })
    }
  }

  const sshTarget = `${migration.source.username}@${migration.source.host}:${migration.source.port}`
  const selectedDestInstance = runningInstances.find((i) => i.id === destinationId)
  const canApprove =
    confirmPlan && (selectedApps.size > 0 || selectedDbs.size > 0) && Boolean(destinationId || migration.destinationInstanceId)
  const isActive = ACTIVE.has(migration.status)
  const progress = migration.status === "COMPLETED" ? 100 : Math.max(0, Math.min(100, migration.progress ?? 0))
  const hostKeyPending = Boolean(migration.source.hostKeyFingerprintPending) && !migration.source.hostKeyFingerprint

  return (
    <Page width="wide">
      <div className="grid min-w-0 grid-cols-1 gap-5">
        <div className="flex items-center">
          <Link
            href="/dashboard/migrations"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <Icon name="arrow-left" size="xs" /> Migrations
          </Link>
        </div>

        <section className="workspace-grid overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm">
          <div className="grid grid-cols-1 gap-5 p-4 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="grid min-w-0 gap-1.5">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                  <h1 className="truncate text-2xl font-medium tracking-[-0.045em] sm:text-[1.75rem]">
                    {migration.name || migration.source.label || migration.source.host}
                  </h1>
                  <p className="surface-sunken flex flex-wrap items-center gap-2 rounded-xl py-1 pr-3 pl-2.5 text-xs">
                    <StatusDot tone={statusTone(migration.status)} motion={statusMotion(migration.status)} />
                    <span className="font-medium">{label(migration.status)}</span>
                    <span className="text-muted-foreground">· {label(migration.stage)}</span>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
                  <span className="truncate">{sshTarget}</span>
                  <CopyButton value={sshTarget} label="" />
                </div>
              </div>

              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span title={formatDateTime(migration.updatedAt)}>Updated {formatRelativeTime(migration.updatedAt)}</span>
                <span className="font-mono font-medium tabular-nums text-foreground">{progress}%</span>
              </div>
            </div>
            <div role="progressbar" aria-label="Migration progress" aria-valuenow={Math.round(progress)} className="surface-sunken h-3 overflow-hidden [mask-image:repeating-linear-gradient(to_right,black_0_5px,transparent_5px_8px)]">
              <div
                className={cn("h-full motion-safe:transition-[width] motion-safe:duration-500",
                  migration.status === "FAILED" ? "bg-destructive" : migration.status === "COMPLETED" ? "bg-success" : "bg-brand")}
                style={{ width: `${progress}%` }}
              />
            </div>

            {migration.error?.message && (
              <Callout
                tone="danger"
                title={migration.error.code ?? "Migration failed"}
                actions={
                  migration.error.retryable ? (
                    <Button size="sm" loading={resume.isPending} onClick={() => void run(() => resume.mutateAsync(undefined), "Migration resumed")}>
                      <Icon name="refresh" /> Resume
                    </Button>
                  ) : undefined
                }
              >
                {migration.error.message}
              </Callout>
            )}

            {migration.warnings.length > 0 && (
              <Callout tone="warning" title="Warnings">
                <ul className="space-y-1 text-xs">
                  {migration.warnings.map((warning) => (
                    <li key={warning}>• {warning}</li>
                  ))}
                </ul>
              </Callout>
            )}
          </div>

          <PhaseRail status={migration.status} />
        </section>

        {isActive && (
          <Callout tone="info" icon="activity" title="Working in the background">
            This page refreshes automatically every few seconds. You can close this tab and come back anytime.
          </Callout>
        )}

        {/* Host key confirmation */}
        {migration.status === "DRAFT" && hostKeyPending && (
          <Callout
            tone="warning"
            icon="fingerprint"
            title="Confirm source host key"
            actions={
              <Button
                loading={confirmHostKey.isPending}
                onClick={() =>
                  void run(
                    () => confirmHostKey.mutateAsync({ fingerprint: migration.source.hostKeyFingerprintPending! }),
                    "Host key confirmed",
                  )
                }
              >
                <Icon name="check" /> Confirm fingerprint
              </Button>
            }
          >
            <p>We connected once and captured this fingerprint. Verify it matches your server before discovery continues.</p>
            <div className="surface-sunken mt-2 flex items-center gap-2 rounded-xl py-1.5 pr-1.5 pl-3">
              <code className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">
                SHA256:{migration.source.hostKeyFingerprintPending}
              </code>
              <CopyButton value={`SHA256:${migration.source.hostKeyFingerprintPending}`} />
            </div>
          </Callout>
        )}

        {/* Step 1: Discovery */}
        {migration.status === "DRAFT" && (
          <section className="grid min-w-0 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm sm:p-6">
            <div className="grid gap-1">
              <h2 className="text-base font-medium tracking-tight">1. Read-only discovery</h2>
              <p className="text-sm text-muted-foreground">
                We connect over SSH and inventory applications, runtimes, databases, containers, proxy config, and open ports. Nothing is copied or changed.
                {migration.source.hostKeyFingerprint ? " Host key is confirmed." : " First run captures the host key for you to confirm."}
              </p>
            </div>
            <div>
              <Button
                variant={hostKeyPending ? "outline" : "default"}
                loading={discover.isPending}
                disabled={hostKeyPending}
                onClick={() => void run(() => discover.mutateAsync(undefined), "Discovery queued")}
              >
                <Icon name="scan-search" />
                {migration.source.hostKeyFingerprint ? "Run discovery" : "Connect and capture host key"}
              </Button>
            </div>
          </section>
        )}

        {/* Step 2: Destination */}
        {["DISCOVERED", "ASSESSED", "AWAITING_APPROVAL"].includes(migration.status) && (
          <section className="grid min-w-0 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm sm:p-6">
            <div className="grid gap-1">
              <h2 className="text-base font-medium tracking-tight">2. Choose a destination</h2>
              <p className="text-sm text-muted-foreground">
                Pick a running instance to assess what can migrate automatically and what needs manual work.
                {migration.status !== "DISCOVERED" ? " You can switch destinations and re-assess anytime." : ""}
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <Select
                value={destinationId}
                onValueChange={(value) => setDestinationId(value ?? "")}
                disabled={runningInstances.length === 0}
              >
                <SelectTrigger className="w-full sm:max-w-sm" aria-label="Destination instance">
                  <SelectValue>
                    {selectedDestInstance
                      ? `${selectedDestInstance.hostname || selectedDestInstance.id} — ${selectedDestInstance.image || "instance"}`
                      : runningInstances.length === 0
                        ? "No running instances available"
                        : "Select an instance"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">Select an instance</SelectItem>
                  {runningInstances.map((instance) => (
                    <SelectItem key={instance.id} value={instance.id}>
                      {instance.hostname || instance.id} — {instance.image || "instance"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant={migration.status === "DISCOVERED" ? "default" : "outline"}
                loading={assess.isPending}
                disabled={!destinationId && !migration.destinationInstanceId}
                onClick={() =>
                  void run(
                    () => assess.mutateAsync({ destinationInstanceId: destinationId || migration.destinationInstanceId || undefined }),
                    "Assessment complete",
                  )
                }
              >
                <Icon name="sparkles" />
                {migration.status === "DISCOVERED" ? "Assess compatibility" : "Re-assess"}
              </Button>
            </div>
          </section>
        )}

        {/* AI Review */}
        {manifest?.aiInsights?.summary && (
          <section className="grid min-w-0 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm sm:p-6">
            <div className="grid gap-1">
              <h2 className="flex items-center gap-2 text-sm font-medium">
                <Icon name="sparkles" size="xs" className="text-brand-ink" /> AI review
              </h2>
              <p className="text-sm text-muted-foreground">{manifest.aiInsights.summary}</p>
            </div>
            <div className="grid gap-3 lg:grid-cols-3">
              {manifest.aiInsights.highlights.length > 0 && (
                <div className="surface-raised grid content-start gap-2 rounded-xl p-3.5">
                  <h3 className="text-xs font-medium text-foreground">Highlights</h3>
                  <ul className="space-y-1.5 text-xs text-muted-foreground">
                    {manifest.aiInsights.highlights.map((item) => (
                      <li key={item}>• {item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {manifest.aiInsights.risks.length > 0 && (
                <div className="surface-raised grid content-start gap-2 rounded-xl p-3.5">
                  <h3 className="text-xs font-medium text-brand-ink">Risks</h3>
                  <ul className="space-y-1.5 text-xs text-muted-foreground">
                    {manifest.aiInsights.risks.map((item) => (
                      <li key={item}>• {item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {manifest.aiInsights.nextSteps.length > 0 && (
                <div className="surface-raised grid content-start gap-2 rounded-xl p-3.5">
                  <h3 className="text-xs font-medium text-foreground">Suggested next steps</h3>
                  <ul className="space-y-1.5 text-xs text-muted-foreground">
                    {manifest.aiInsights.nextSteps.map((item) => (
                      <li key={item}>• {item}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Inventory */}
        {manifest && (
          <section className="grid min-w-0 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm sm:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-medium tracking-tight">Discovered inventory</h2>
              <p className="font-mono text-xs text-muted-foreground tabular-nums">
                {manifest.applications.length} app{manifest.applications.length === 1 ? "" : "s"} · {manifest.databases.length} database{manifest.databases.length === 1 ? "" : "s"} · {manifest.networking.domains.length} domain{manifest.networking.domains.length === 1 ? "" : "s"}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="surface-raised grid gap-1 rounded-xl p-3">
                <span className="text-xs text-muted-foreground">CPU</span>
                <span className="font-mono text-base font-medium tabular-nums">{manifest.requirements?.cpu ?? "—"} vCPU</span>
              </div>
              <div className="surface-raised grid gap-1 rounded-xl p-3">
                <span className="text-xs text-muted-foreground">RAM</span>
                <span className="font-mono text-base font-medium tabular-nums">{manifest.requirements?.ramMb ?? "—"} MB</span>
              </div>
              <div className="surface-raised grid gap-1 rounded-xl p-3">
                <span className="text-xs text-muted-foreground">Disk</span>
                <span className="font-mono text-base font-medium tabular-nums">{manifest.requirements?.storageGb ?? "—"} GB</span>
              </div>
              <div className="surface-raised grid gap-1 rounded-xl p-3">
                <span className="text-xs text-muted-foreground">Docker</span>
                <span className="font-mono text-base font-medium">{manifest.requirements?.needsDocker ? "Required" : "Not needed"}</span>
              </div>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="grid content-start gap-2">
                <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Applications</h3>
                {manifest.applications.length === 0 ? (
                  <p className="surface-sunken rounded-xl p-3 text-xs text-muted-foreground">No applications detected.</p>
                ) : (
                  <ul className="grid gap-2">
                    {manifest.applications.map((app) => (
                      <li key={app.id} className="surface-raised grid gap-1 rounded-xl p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{app.name}</span>
                          <span className="font-mono text-[0.6875rem] text-muted-foreground">
                            {app.kind} · {app.manager}
                          </span>
                        </div>
                        <p className="truncate font-mono text-muted-foreground">{app.rootPath ?? "directory unknown"}</p>
                        {app.domains.length > 0 && <p className="truncate text-muted-foreground">Domains: {app.domains.join(", ")}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="grid content-start gap-2">
                <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Databases</h3>
                {manifest.databases.length === 0 ? (
                  <p className="surface-sunken rounded-xl p-3 text-xs text-muted-foreground">No databases detected.</p>
                ) : (
                  <ul className="grid gap-2">
                    {manifest.databases.map((db) => (
                      <li key={db.id} className="surface-raised grid gap-1 rounded-xl p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{db.engine}</span>
                          <span className="font-mono text-[0.6875rem] text-muted-foreground">{db.version ?? "version unknown"}</span>
                        </div>
                        <p className="text-muted-foreground">{db.envFile ? `Connection in ${db.envFile}` : "Connection details not found"}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Step 3: Compatibility & Approval */}
        {report && (
          <section className="grid min-w-0 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm sm:p-6">
            <div className="grid gap-1">
              <h2 className="text-base font-medium tracking-tight">3. Review compatibility</h2>
              <p className="text-sm text-muted-foreground">
                {report.ready ? "Everything selected can be migrated automatically." : "Some items need manual work before they can be migrated."}
              </p>
            </div>

            {report.blockers.length > 0 && (
              <Callout tone="danger" title="Blockers">
                <ul className="space-y-1 text-xs">
                  {report.blockers.map((blocker) => (
                    <li key={blocker}>• {blocker}</li>
                  ))}
                </ul>
              </Callout>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="grid content-start gap-2">
                <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Applications</h3>
                <ul className="grid gap-2">
                  {report.applications.map((app) => {
                    const style = compatibilityStyle(app.compatibility)
                    const ready = app.compatibility === "READY"
                    return (
                      <li key={app.applicationId} className="surface-raised rounded-xl p-3 text-xs">
                        <label className={cn("flex items-start gap-2.5", ready ? "cursor-pointer" : "opacity-75")}>
                          <Checkbox
                            className="mt-0.5"
                            checked={selectedApps.has(app.applicationId)}
                            disabled={!ready}
                            onCheckedChange={() => toggle(selectedApps, app.applicationId, setSelectedApps)}
                          />
                          <span className="grid min-w-0 flex-1 gap-1">
                            <span className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-foreground">{app.name}</span>
                              <span className={cn("inline-flex items-center gap-1.5 font-medium", style.text)}>
                                <StatusDot tone={style.tone} size="sm" />
                                {label(app.compatibility)}
                              </span>
                            </span>
                            {app.reasons.length > 0 && <span className="text-muted-foreground">{app.reasons.join(" ")}</span>}
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              </div>

              <div className="grid content-start gap-2">
                <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Databases</h3>
                <ul className="grid gap-2">
                  {report.databases.map((db) => {
                    const style = compatibilityStyle(db.compatibility)
                    const ready = db.compatibility === "READY"
                    return (
                      <li key={db.databaseId} className="surface-raised rounded-xl p-3 text-xs">
                        <label className={cn("flex items-start gap-2.5", ready ? "cursor-pointer" : "opacity-75")}>
                          <Checkbox
                            className="mt-0.5"
                            checked={selectedDbs.has(db.databaseId)}
                            disabled={!ready}
                            onCheckedChange={() => toggle(selectedDbs, db.databaseId, setSelectedDbs)}
                          />
                          <span className="grid min-w-0 flex-1 gap-1">
                            <span className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-foreground">{db.engine}</span>
                              <span className={cn("inline-flex items-center gap-1.5 font-medium", style.text)}>
                                <StatusDot tone={style.tone} size="sm" />
                                {label(db.compatibility)}
                              </span>
                            </span>
                            {db.reasons.length > 0 && <span className="text-muted-foreground">{db.reasons.join(" ")}</span>}
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              </div>
            </div>

            {["ASSESSED", "AWAITING_APPROVAL"].includes(migration.status) && (
              <div className="surface-sunken grid gap-3.5 rounded-xl p-4">
                {!migration.destinationInstanceId && (
                  <div className="grid gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">Destination instance</span>
                    <Select
                      value={destinationId}
                      onValueChange={(value) => setDestinationId(value ?? "")}
                      disabled={runningInstances.length === 0}
                    >
                      <SelectTrigger size="sm" className="w-full max-w-sm">
                        <SelectValue>
                          {selectedDestInstance
                            ? `${selectedDestInstance.hostname || selectedDestInstance.id} — ${selectedDestInstance.image || "instance"}`
                            : "Select an instance"}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="">Select an instance</SelectItem>
                        {runningInstances.map((instance) => (
                          <SelectItem key={instance.id} value={instance.id}>
                            {instance.hostname || instance.id} — {instance.image || "instance"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <label className="flex cursor-pointer items-start gap-2.5 text-sm text-muted-foreground">
                  <Checkbox className="mt-0.5" checked={confirmPlan} onCheckedChange={(checked) => setConfirmPlan(checked === true)} />
                  <span>
                    I confirm this plan. Deplogram reads my source server, copies the selected files and databases, and does not change DNS or stop the source.
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant={migration.approvedAt ? "outline" : "default"}
                    loading={approve.isPending}
                    disabled={!canApprove}
                    onClick={() =>
                      void run(
                        () =>
                          approve.mutateAsync({
                            selectedApplicationIds: [...selectedApps],
                            selectedDatabaseIds: [...selectedDbs],
                            destinationInstanceId: destinationId || migration.destinationInstanceId || undefined,
                            confirm: true,
                          }),
                        "Migration plan approved",
                      )
                    }
                  >
                    <Icon name="check" /> Approve plan
                  </Button>
                  {migration.approvedAt && (
                    <Button loading={execute.isPending} onClick={() => void run(() => execute.mutateAsync(undefined), "Migration started")}>
                      <Icon name="play" /> Start migration
                    </Button>
                  )}
                </div>
              </div>
            )}

            {migration.approvedAt && !["ASSESSED", "AWAITING_APPROVAL", "QUEUED", "RUNNING", "FAILED", "COMPLETED"].includes(migration.status) && (
              <p className="text-xs text-muted-foreground">Plan approved {formatDateTime(migration.approvedAt)}.</p>
            )}
          </section>
        )}

        {/* Step 4: Verification */}
        {migration.status === "AWAITING_VERIFICATION" && (
          <section className="grid min-w-0 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm sm:p-6">
            <div className="grid gap-1">
              <h2 className="text-base font-medium tracking-tight">4. Verify the destination</h2>
              <p className="text-sm text-muted-foreground">Open the destination app and verify your important flows before cutting over.</p>
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 text-sm text-muted-foreground">
              <Checkbox className="mt-0.5" checked={verified} onCheckedChange={(checked) => setVerified(checked === true)} />
              <span>I tested the destination and it works as expected.</span>
            </label>
            <textarea
              value={verifyNotes}
              onChange={(e) => setVerifyNotes(e.target.value)}
              rows={3}
              placeholder="Optional notes on what you tested…"
              className="surface-sunken min-h-20 w-full resize-y rounded-xl px-3.5 py-2.5 text-sm outline-none placeholder:text-muted-foreground/60 focus-visible:ring-2 focus-visible:ring-ring/50"
            />
            <div>
              <Button
                loading={verify.isPending}
                disabled={!verified}
                onClick={() => void run(() => verify.mutateAsync({ confirmed: true, notes: verifyNotes || undefined }), "Destination verified")}
              >
                <Icon name="check" /> Confirm verification
              </Button>
            </div>
          </section>
        )}

        {/* Step 5: Cutover */}
        {migration.status === "CUTOVER_PENDING" && (
          <section className="grid min-w-0 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm sm:p-6">
            <div className="grid gap-1">
              <h2 className="text-base font-medium tracking-tight">5. Cut over</h2>
              <p className="text-sm text-muted-foreground">Deplogram never changes DNS automatically. Update your DNS records, then confirm here.</p>
            </div>
            {manifest?.networking.domains.length ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground">Domains:</span>
                {manifest.networking.domains.map((domain) => (
                  <span key={domain} className="surface-sunken rounded-lg px-2 py-0.5 font-mono text-xs text-foreground">
                    {domain}
                  </span>
                ))}
              </div>
            ) : null}
            <div className="grid gap-2.5">
              <label className="flex cursor-pointer items-start gap-2.5 text-sm text-muted-foreground">
                <Checkbox className="mt-0.5" checked={dnsChanged} onCheckedChange={(checked) => setDnsChanged(checked === true)} />
                <span>I updated DNS / traffic routing myself.</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2.5 text-sm text-muted-foreground">
                <Checkbox className="mt-0.5" checked={confirmCutover} onCheckedChange={(checked) => setConfirmCutover(checked === true)} />
                <span>I confirm the cutover. Keep my source server running until I am ready to decommission it.</span>
              </label>
            </div>
            <div>
              <Button
                loading={cutover.isPending}
                disabled={!dnsChanged || !confirmCutover}
                onClick={() => void run(() => cutover.mutateAsync({ dnsChangedByCustomer: true, confirm: true }), "Cutover confirmed")}
              >
                <Icon name="check" /> Complete cutover
              </Button>
            </div>
          </section>
        )}

        {/* Completed */}
        {migration.status === "COMPLETED" && (
          <Callout tone="success" title="Migration complete">
            Source credentials were wiped automatically. Your source server is untouched — shut it down only when you&apos;re ready.
          </Callout>
        )}

        {/* Activity log */}
        <section className="grid gap-3 rounded-2xl border border-border/70 bg-card p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
            <h2 className="text-base font-medium tracking-tight">Activity log</h2>
            <span className="text-xs text-muted-foreground">Credentials redacted · auto-refreshes</span>
          </div>
          <div className="surface-sunken max-h-80 overflow-y-auto rounded-xl p-3 font-mono text-xs">
            {logsQuery.isPending ? (
              <p role="status" className="py-4 text-center text-muted-foreground">Loading activity…</p>
            ) : logsQuery.error && !logsQuery.data ? (
              <ErrorState title="Activity didn’t load." onRetry={() => void logsQuery.refetch()} />
            ) : (logsQuery.data ?? []).length === 0 ? (
              <p className="py-4 text-center font-sans text-sm text-muted-foreground">No activity yet.</p>
            ) : (
              <div className="grid gap-1.5">
                {[...(logsQuery.data ?? [])].reverse().map((entry) => (
                  <div key={entry.id} className="flex flex-wrap gap-x-3 gap-y-0.5 leading-relaxed sm:flex-nowrap">
                    <span className="shrink-0 text-muted-foreground tabular-nums">{formatDateTime(entry.createdAt)}</span>
                    <span
                      className={cn(
                        "w-14 shrink-0 uppercase",
                        entry.level === "error"
                          ? "text-destructive"
                          : entry.level === "warn"
                            ? "text-brand-ink"
                            : "text-muted-foreground",
                      )}
                    >
                      {entry.level}
                    </span>
                    <span className="min-w-0 basis-full text-foreground [overflow-wrap:anywhere] sm:flex-1">{entry.message}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </Page>
  )
}

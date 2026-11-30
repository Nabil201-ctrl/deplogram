"use client"

import * as React from "react"
import { useParams } from "next/navigation"
import Link from "next/link"
import { useState } from "react"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { StatusDot } from "@/components/shared/status-dot"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { cn } from "@/lib/utils"
import { formatDate, formatRelativeTime } from "@/lib/format"
import { useInstances, useInstancePlans, type Instance } from "@/features/instances/instances"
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
  type Migration,
  type MigrationManifest,
} from "@/features/migrations/migrations"
import { notify } from "@/components/feedback"

const ACTIVE = new Set(["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"])

function label(value: string): string {
  return value.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())
}

function formatDateTime(value?: string | null): string {
  if (!value) return "—"
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })
}

function compatibilityTone(value: string): "chart-1" | "chart-2" | "chart-3" | "chart-4" {
  if (value === "READY") return "chart-1"
  if (value === "REQUIRES_INPUT") return "chart-2"
  return "chart-4"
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

  const [destinationId, setDestinationId] = useState("")
  const [selectedApps, setSelectedApps] = useState<Set<string>>(new Set())
  const [selectedDbs, setSelectedDbs] = useState<Set<string>>(new Set())
  const [confirmPlan, setConfirmPlan] = useState(false)
  const [verified, setVerified] = useState(false)
  const [verifyNotes, setVerifyNotes] = useState("")
  const [dnsChanged, setDnsChanged] = useState(false)
  const [confirmCutover, setConfirmCutover] = useState(false)

  const migration = detail.data
  const manifest = manifestQuery.data as MigrationManifest | undefined
  const report = manifest?.compatibility as any | null | undefined
  const instancesData = useInstances()
  const runningInstances = (instancesData.data?.items ?? []).filter((instance: Instance) => instance.status === "running")

  React.useEffect(() => {
    if (!migration) return
    if (!destinationId && migration.destinationInstanceId) setDestinationId(migration.destinationInstanceId)
  }, [migration, destinationId])

  React.useEffect(() => {
    if (!report) return
    setSelectedApps(new Set(report.applications.filter((a: any) => a.compatibility === "READY").map((a: any) => a.applicationId)))
    setSelectedDbs(new Set(report.databases.filter((d: any) => d.compatibility === "READY").map((d: any) => d.databaseId)))
  }, [report])

  const runningInstancesMapped = runningInstances.map((i) => ({
    id: i.id,
    hostname: i.hostname,
    image: i.image,
  }))

  if (detail.isPending) {
    return (
      <Page width="wide">
        <PageHeader title="Migration" />
        <Skeleton className="h-96 rounded-xl" />
      </Page>
    )
  }

  if (detail.error || !migration) {
    return (
      <Page width="wide">
        <PageHeader back={{ label: "Back to migrations", href: "/dashboard/migrations" }} title="Migration" />
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {detail.error instanceof Error ? detail.error.message : String(detail.error)}
        </div>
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
    } catch (err) {
      notify.error(err instanceof Error ? err : new Error(String(err)), { title: "That migration action didn't complete." })
    }
  }

  const canApprove = confirmPlan && (selectedApps.size > 0 || selectedDbs.size > 0) && Boolean(destinationId || migration.destinationInstanceId)
  const isActive = ACTIVE.has(migration.status)
  const progress = migration.status === "COMPLETED" ? 100 : migration.progress

  return (
    <div className="grid gap-6">
      <section className="relative overflow-hidden rounded-3xl border border-border/70 bg-card">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-40 mask-fade-edges" />
        <div className="relative grid gap-8 p-6 sm:p-8">
          <div className="grid min-w-0 content-start gap-5">
            <div className="grid gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                <h1 className="animate-in truncate text-2xl font-semibold tracking-[-0.02em] duration-500 fade-in slide-in-from-bottom-1 ease-out-expo sm:text-[1.75rem] motion-reduce:animate-none">
                  {migration.name || migration.source.label || migration.source.host}
                </h1>
                <p className="surface-sunken flex items-center gap-2 rounded-full py-1 pr-3 pl-2.5 text-xs">
                  <StatusDot tone={statusTone(migration.status)} motion={statusMotion(migration.status)} />
                  <span className="font-medium capitalize">{migration.status}</span>
                  <span className="text-muted-foreground">· {label(migration.stage)}</span>
                </p>
              </div>
              <span className="font-mono text-xs text-muted-foreground truncate">{migration.source.username}@{migration.source.host}:{migration.source.port}</span>
            </div>
            <div className="flex items-end justify-between gap-3">
              <span className="text-xs text-muted-foreground">Updated {formatDateTime(migration.updatedAt)}</span>
              <Link href="/dashboard/migrations" className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
                All migrations
              </Link>
            </div>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted">
            <div className={cn("h-full rounded-full transition-all duration-500", migration.status === "FAILED" ? "bg-destructive" : "bg-brand")} style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} />
          </div>
          {migration.error?.message && (
            <div className="mt-4 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <p className="font-medium">{migration.error.code ?? "Migration failed"}</p>
              <p className="mt-1">{migration.error.message}</p>
              {migration.error.retryable && (
                <Button className="mt-3" size="sm" loading={resume.isPending} onClick={() => void run(() => resume.mutateAsync(undefined), "Migration resumed")}>
                  Resume
                </Button>
              )}
            </div>
          )}
          {migration.warnings.length > 0 && (
            <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
              {migration.warnings.map((warning) => (
                <li key={warning}>• {warning}</li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {isActive && (
        <section className="rounded-lg border border-border/60 p-5">
          <p className="text-sm text-muted-foreground">Working on it. This page updates automatically.</p>
          <p className="mt-1 text-xs text-muted-foreground">You can close this tab; the worker keeps running in the background.</p>
        </section>
      )}

      {migration.status === "DRAFT" && migration.source.hostKeyFingerprintPending && !migration.source.hostKeyFingerprint && (
        <section className="rounded-lg border border-brand/40 bg-brand/5 p-5">
          <h3 className="text-sm font-medium">Confirm source host key</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            We connected once and captured this fingerprint. Confirm it matches your server before discovery continues.
            Later connections reject a different key.
          </p>
          <p className="mt-3 break-all font-mono text-xs text-muted-foreground">SHA256:{migration.source.hostKeyFingerprintPending}</p>
          <Button
            className="mt-4"
            loading={confirmHostKey.isPending}
            onClick={() =>
              void run(
                () =>
                  confirmHostKey.mutateAsync({
                    fingerprint: migration.source.hostKeyFingerprintPending!,
                  }),
                "Host key confirmed",
              )
            }
          >
            Confirm fingerprint
          </Button>
        </section>
      )}

      {migration.status === "DRAFT" && (
        <section className="rounded-lg border border-border/60 p-5">
          <h3 className="text-sm font-medium">1. Read-only discovery</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            We connect over SSH and inventory applications, runtimes, databases, containers, proxy config and open ports. Nothing is copied or changed.
            {migration.source.hostKeyFingerprint ? " Host key is confirmed." : " First run captures the host key for you to confirm."}
          </p>
          <Button
            className="mt-4"
            loading={discover.isPending}
            disabled={Boolean(migration.source.hostKeyFingerprintPending) && !migration.source.hostKeyFingerprint}
            onClick={() => void run(() => discover.mutateAsync(undefined), "Discovery queued")}
          >
            {migration.source.hostKeyFingerprint ? "Run discovery" : "Connect and capture host key"}
          </Button>
        </section>
      )}

      {["DISCOVERED", "ASSESSED", "AWAITING_APPROVAL"].includes(migration.status) && (
        <section className="rounded-lg border border-border/60 p-5">
          <h3 className="text-sm font-medium">2. Choose a destination</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Pick a running instance. We assess what can move and what needs manual work.
            {migration.status !== "DISCOVERED" ? " You can change the destination and re-assess." : ""}
          </p>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="grid flex-1 gap-2 text-sm">
              <span className="text-xs text-muted-foreground">Destination instance</span>
              <Select
                value={destinationId}
                onValueChange={(value) => setDestinationId(value ?? "")}
                disabled={runningInstancesMapped.length === 0}
              >
                <SelectTrigger className="h-9 rounded-lg border border-border bg-background px-3 font-normal">
                  <SelectValue>{destinationId ? "Selected" : "Select an instance"}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">Select an instance</SelectItem>
                  {runningInstancesMapped.map((instance) => (
                    <SelectItem key={instance.id} value={instance.id}>
                      {instance.hostname || instance.id} — {instance.image || "instance"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              loading={assess.isPending}
              disabled={!destinationId && !migration.destinationInstanceId}
              onClick={() =>
                void run(() => assess.mutateAsync({ destinationInstanceId: destinationId || migration.destinationInstanceId || undefined }), "Assessment complete")
              }
            >
              {migration.status === "DISCOVERED" ? "Assess compatibility" : "Re-assess"}
            </Button>
          </div>
        </section>
      )}

      {manifest?.aiInsights?.summary && (
        <section className="rounded-lg border border-border/60 p-5">
          <h3 className="text-sm font-medium">AI review</h3>
          <p className="mt-1 text-sm text-muted-foreground">{manifest.aiInsights.summary}</p>
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            {manifest.aiInsights.highlights.length > 0 && (
              <div>
                <h4 className="text-xs font-medium text-muted-foreground">Highlights</h4>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {manifest.aiInsights.highlights.map((item) => (
                    <li key={item}>• {item}</li>
                  ))}
                </ul>
              </div>
            )}
            {manifest.aiInsights.risks.length > 0 && (
              <div>
                <h4 className="text-xs font-medium text-muted-foreground">Risks</h4>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {manifest.aiInsights.risks.map((item) => (
                    <li key={item}>• {item}</li>
                  ))}
                </ul>
              </div>
            )}
            {manifest.aiInsights.nextSteps.length > 0 && (
              <div>
                <h4 className="text-xs font-medium text-muted-foreground">Suggested next steps</h4>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {manifest.aiInsights.nextSteps.map((item) => (
                    <li key={item}>• {item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}

      {manifest && (
        <section className="rounded-lg border border-border/60 p-5">
          <h3 className="text-sm font-medium">Inventory</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {manifest.applications.length} application{manifest.applications.length === 1 ? "" : "s"} · {manifest.databases.length} database{manifest.databases.length === 1 ? "" : "s"} · {manifest.networking.domains.length} domain{manifest.networking.domains.length === 1 ? "" : "s"}
          </p>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div>
              <h4 className="text-xs font-medium text-muted-foreground">Applications</h4>
              {manifest.applications.length === 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">No applications detected.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {manifest.applications.map((app: any) => (
                    <li key={app.id} className="rounded-md border border-border/60 p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-foreground">{app.name}</span>
                        <span className="text-xs text-muted-foreground">{app.kind} · {app.manager}</span>
                      </div>
                      <p className="mt-1 font-mono text-xs text-muted-foreground">{app.rootPath ?? "directory unknown"}</p>
                      {app.domains.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Domains: {app.domains.join(", ")}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h4 className="text-xs font-medium text-muted-foreground">Databases</h4>
              {manifest.databases.length === 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">No databases detected.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {manifest.databases.map((db: any) => (
                    <li key={db.id} className="rounded-md border border-border/60 p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-foreground">{db.engine}</span>
                        <span className="text-xs text-muted-foreground">{db.version ?? "version unknown"}</span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{db.envFile ? `Connection in ${db.envFile}` : "Connection details not found"}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="mt-4 grid gap-2 text-xs text-muted-foreground sm:grid-cols-4">
            <div className="rounded-md border border-border/60 p-3">CPU <span className="block text-base text-foreground">{manifest.requirements?.cpu ?? "—"}</span></div>
            <div className="rounded-md border border-border/60 p-3">RAM <span className="block text-base text-foreground">{manifest.requirements?.ramMb ?? "—"} MB</span></div>
            <div className="rounded-md border border-border/60 p-3">Disk <span className="block text-base text-foreground">{manifest.requirements?.storageGb ?? "—"} GB</span></div>
            <div className="rounded-md border border-border/60 p-3">Docker <span className="block text-base text-foreground">{manifest.requirements?.needsDocker ? "Required" : "Not needed"}</span></div>
          </div>
        </section>
      )}

      {report && (
        <section className="rounded-lg border border-border/60 p-5">
          <h3 className="text-sm font-medium">3. Review compatibility</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {report.ready ? "Everything selected can be migrated automatically." : "Some items need manual work before they can be migrated."}
          </p>

          {report.blockers.length > 0 && (
            <div className="mt-4 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <p className="font-medium">Blockers</p>
              <ul className="mt-1 space-y-1">
                {report.blockers.map((blocker: string) => (
                  <li key={blocker}>• {blocker}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div>
              <h4 className="text-xs font-medium text-muted-foreground">Applications</h4>
              <ul className="mt-2 space-y-2">
                {report.applications.map((app: any) => (
                  <li key={app.applicationId} className="rounded-md border border-border/60 p-3 text-xs">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-1 accent-brand"
                        checked={selectedApps.has(app.applicationId)}
                        disabled={app.compatibility !== "READY"}
                        onChange={() => toggle(selectedApps, app.applicationId, setSelectedApps)}
                      />
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{app.name}</span>
                          <span className={cn("text-xs", compatibilityTone(app.compatibility))}>{label(app.compatibility)}</span>
                        </span>
                        <span className="mt-1 block text-xs text-muted-foreground">{app.reasons.join(" ")}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-medium text-muted-foreground">Databases</h4>
              <ul className="mt-2 space-y-2">
                {report.databases.map((db: any) => (
                  <li key={db.databaseId} className="rounded-md border border-border/60 p-3 text-xs">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-1 accent-brand"
                        checked={selectedDbs.has(db.databaseId)}
                        disabled={db.compatibility !== "READY"}
                        onChange={() => toggle(selectedDbs, db.databaseId, setSelectedDbs)}
                      />
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{db.engine}</span>
                          <span className={cn("text-xs", compatibilityTone(db.compatibility))}>{label(db.compatibility)}</span>
                        </span>
                        <span className="mt-1 block text-xs text-muted-foreground">{db.reasons.join(" ")}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {["ASSESSED", "AWAITING_APPROVAL"].includes(migration.status) && (
            <div className="mt-5 space-y-3 border-t border-border/60 pt-4">
              {!migration.destinationInstanceId && (
                <div className="grid gap-2 text-sm">
                  <span className="text-xs text-muted-foreground">Destination instance</span>
                  <Select
                    value={destinationId}
                    onValueChange={(value) => setDestinationId(value ?? "")}
                    disabled={runningInstancesMapped.length === 0}
                  >
                    <SelectTrigger className="h-9 rounded-lg border border-border bg-background px-3 font-normal">
                      <SelectValue>{destinationId ? "Selected" : "Select an instance"}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="">Select an instance</SelectItem>
                      {runningInstancesMapped.map((instance) => (
                        <SelectItem key={instance.id} value={instance.id}>
                          {instance.hostname || instance.id} — {instance.image || "instance"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <label className="flex items-start gap-2 text-sm text-muted-foreground">
                <input type="checkbox" className="mt-1 accent-brand" checked={confirmPlan} onChange={(event) => setConfirmPlan(event.target.checked)} />
                <span>I confirm this plan. I understand Deplogram reads my source server, copies selected files and databases, and does not change DNS or stop the source.</span>
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  loading={approve.isPending}
                  disabled={!canApprove}
                  onClick={() =>
                    void run(() =>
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
                  Approve plan
                </Button>
                {migration.approvedAt && (
                  <Button loading={execute.isPending} onClick={() => void run(() => execute.mutateAsync(undefined), "Migration started")}>
                    Start migration
                  </Button>
                )}
              </div>
            </div>
          )}

          {migration.approvedAt && !["ASSESSED", "AWAITING_APPROVAL", "QUEUED", "RUNNING", "FAILED", "COMPLETED"].includes(migration.status) && (
            <p className="mt-4 text-xs text-muted-foreground">Plan approved {formatDateTime(migration.approvedAt)}.</p>
          )}
        </section>
      )}

      {migration.status === "AWAITING_VERIFICATION" && (
        <section className="rounded-lg border border-border/60 p-5">
          <h3 className="text-sm font-medium">4. Verify the destination</h3>
          <p className="mt-1 text-sm text-muted-foreground">Open the destination site or app and test the important flows before cutting over.</p>
          <label className="mt-4 flex items-start gap-2 text-sm text-muted-foreground">
            <input type="checkbox" className="mt-1 accent-brand" checked={verified} onChange={(event) => setVerified(event.target.checked)} />
            <span>I tested the destination and it works.</span>
          </label>
          <Input
            value={verifyNotes}
            onChange={(e) => setVerifyNotes(e.target.value)}
            placeholder="Optional notes (what you tested)"
            className="mt-3 min-h-20 w-full rounded-lg border border-border bg-background px-3 py-2 font-normal"
          />
          <Button
            className="mt-3"
            loading={verify.isPending}
            disabled={!verified}
            onClick={() => void run(() => verify.mutateAsync({ confirmed: true, notes: verifyNotes || undefined }), "Destination verified")}
          >
            Confirm verification
          </Button>
        </section>
      )}

      {migration.status === "CUTOVER_PENDING" && (
        <section className="rounded-lg border border-border/60 p-5">
          <h3 className="text-sm font-medium">5. Cut over</h3>
          <p className="mt-1 text-sm text-muted-foreground">Deplogram never changes DNS automatically. Update your DNS or traffic yourself, then confirm here.</p>
          {manifest?.networking.domains.length ? (
            <p className="mt-3 text-sm text-muted-foreground">Domains to point at the destination: <span className="font-mono text-xs">{manifest.networking.domains.join(", ")}</span></p>
          ) : null}
          <label className="mt-4 flex items-start gap-2 text-sm text-muted-foreground">
            <input type="checkbox" className="mt-1 accent-brand" checked={dnsChanged} onChange={(event) => setDnsChanged(event.target.checked)} />
            <span>I changed DNS/traffic myself.</span>
          </label>
          <label className="mt-2 flex items-start gap-2 text-sm text-muted-foreground">
            <input type="checkbox" className="mt-1 accent-brand" checked={confirmCutover} onChange={(event) => setConfirmCutover(event.target.checked)} />
            <span>I confirm the cutover. Keep my source server running until I am satisfied.</span>
          </label>
          <Button
            className="mt-4"
            loading={cutover.isPending}
            disabled={!dnsChanged || !confirmCutover}
            onClick={() => void run(() => cutover.mutateAsync({ dnsChangedByCustomer: true, confirm: true }), "Cutover confirmed")}
          >
            Complete cutover
          </Button>
        </section>
      )}

      {migration.status === "COMPLETED" && (
        <section className="rounded-lg border border-brand/40 bg-brand/5 p-5">
          <h3 className="text-sm font-medium text-brand">Migration complete</h3>
          <p className="mt-1 text-sm text-muted-foreground">Source credentials were wiped. Your source server is untouched; shut it down only when you are ready.</p>
        </section>
      )}

      <section className="rounded-lg border border-border/60 p-5">
        <h3 className="text-sm font-medium">Activity log</h3>
        <p className="mt-1 text-sm text-muted-foreground">Credentials are redacted. Updates every few seconds.</p>
        <div className="mt-4 max-h-80 space-y-2 overflow-y-auto">
          {(logsQuery.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No activity yet.</p>
          ) : (
            [...(logsQuery.data ?? [])].reverse().map((entry: any) => (
              <div key={entry.id} className="flex gap-3 text-xs">
                <span className="w-32 shrink-0 text-muted-foreground">{formatDateTime(entry.createdAt)}</span>
                <span className={cn("w-20 shrink-0 uppercase", entry.level === "error" ? "text-destructive" : entry.level === "warn" ? "text-warning" : "text-muted-foreground")}>{entry.level}</span>
                <span className="min-w-0 text-foreground">{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  )
}

function statusTone(status: string): "success" | "progress" | "danger" | "muted" {
  const key = status.trim().toUpperCase()
  if (key === "COMPLETED") return "success"
  if (["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"].includes(key)) return "progress"
  if (["FAILED", "ERROR"].includes(key)) return "danger"
  return "muted"
}

function statusMotion(status: string): "live" | "progress" | "still" {
  const key = status.trim().toUpperCase()
  if (key === "COMPLETED") return "live"
  if (["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"].includes(key)) return "progress"
  return "still"
}

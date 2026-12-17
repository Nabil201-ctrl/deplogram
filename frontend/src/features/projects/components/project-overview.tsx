"use client"

import Link from "next/link"

import { cn } from "@/lib/utils"
import { formatCompact, formatDuration, formatPercent, formatRelativeTime, shortSha } from "@/lib/format"
import { runtimes } from "@/content/runtimes"
import { useProject, useProjectMetrics, type Project } from "@/features/projects/projects"
import { useDeployment, useDeployments, isInProgress, type Deployment } from "@/features/deployments/deployments"
import { DeploymentStatus, deploymentStatusMeta } from "@/features/deployments/components/deployment-status"
import { deploymentHref, useDeploymentActions } from "@/features/deployments/components/use-deployment-actions"
import { ProjectGate } from "@/features/projects/components/project-gate"
import { LiveSignal } from "@/features/projects/components/live-signal"
import { StatusDot } from "@/components/shared/status-dot"
import { Icon } from "@/components/shared/icon"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Sparkline, type ChartColor } from "@/components/charts"
import { SettingRow, SettingsTable } from "@/components/shared/settings-table"

const panel = "min-w-0 overflow-hidden rounded-2xl border border-border/70 bg-card"

function LatestRelease({ deployment: d }: { deployment: Deployment }) {
  const { tone } = deploymentStatusMeta(d.state, d.live)
  const pending = isInProgress(d.state)
  const step = {
    QUEUED: 0, BUILDING: 1, BUILD_FAILED: 1, BUILT: 2, DEPLOYING: 2,
    DEPLOY_FAILED: 2, RUNNING: 3, CRASHED: 3, DELETED: -1,
  }[d.state]

  return (
    <Link href={deploymentHref(d)} className="surface-raised group grid min-w-0 grid-cols-1 gap-3 rounded-xl p-4 transition-colors hover:border-brand/40">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Latest deployment</h2>
        <DeploymentStatus state={d.state} live={d.live} appearance="pill" />
      </div>
      <div>
        <p className="truncate text-sm" title={d.commit.message}>{d.commit.message || "Deployment"}</p>
        <p className="mt-1 truncate text-xs text-muted-foreground">{shortSha(d.commit.sha)} · {d.commit.author.name} · {formatRelativeTime(d.createdAt)}</p>
      </div>
      {step >= 0 && (
        <ol className="grid grid-cols-4 gap-1.5 text-xs text-muted-foreground">
          {["Source", "Build", "Deploy", d.state === "RUNNING" && !d.live ? "Ready" : "Live"].map((label, i) => (
            <li key={label} aria-current={i === step && pending ? "step" : undefined}>
              <span aria-hidden className={cn("mb-1.5 block h-1.5 [mask-image:repeating-linear-gradient(90deg,black_0_5px,transparent_5px_7px)]",
                i > step ? "bg-foreground/10" : i < step ? "bg-foreground/40" :
                  tone === "danger" ? "bg-destructive" : pending ? "bg-brand motion-safe:animate-pulse" : "bg-success")} />
              {label}
            </li>
          ))}
        </ol>
      )}
      <div className="flex items-center justify-between border-t pt-3 text-xs">
        <span className="text-muted-foreground">{d.durationSeconds != null ? `Build & deploy · ${formatDuration(d.durationSeconds)}` : pending ? "In progress" : "Duration unavailable"}</span>
        <span className="flex items-center gap-1.5 group-hover:text-brand-ink">View deployment <Icon name="arrow-right" size="xs" /></span>
      </div>
    </Link>
  )
}

function Stage({ project }: { project: Project }) {
  const latest = useDeployment(project.latest?.id ?? "")
  const { startRedeploy } = useDeploymentActions()
  const deploying = isInProgress(latest.data?.state ?? project.state)
  const runtime = runtimes.find(r => r.id === project.runtime)
  const url = project.url

  return (
    <section aria-label={project.name} className={panel}>
      <div className="workspace-grid grid grid-cols-1 items-center gap-6 px-4 py-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,40%)] lg:gap-8 lg:p-7">
        <div className="grid min-w-0 grid-cols-1 gap-5">
          <div className="flex items-center gap-3">
            <span className="surface-raised grid size-12 shrink-0 place-items-center rounded-xl">
              <Icon name={runtime?.icon ?? "package"} size="lg" label={runtime?.name ?? project.runtime} />
            </span>
            <div className="grid min-w-0 grid-cols-1 gap-1">
              <h1 className="truncate text-2xl font-medium tracking-[-0.045em] sm:text-3xl" title={project.name}>{project.name}</h1>
              {url ? (
                <a href={`https://${url}`} target="_blank" rel="noreferrer" className="flex w-fit max-w-full items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
                  <StatusDot size="sm" tone="success" motion="live" />
                  <span className="truncate">{url}</span><Icon name="arrow-up-right" size="xs" />
                </a>
              ) : <p className="text-sm text-muted-foreground">No live URL</p>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
            <span className="surface-sunken flex min-w-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5">
              <Icon name="github" size="xs" /><span className="truncate">{project.repository}</span>
            </span>
            <span className="surface-sunken flex min-w-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5">
              <Icon name="git-branch" size="xs" /><span className="truncate">{project.branch}</span>
            </span>
          </div>
          <div className="flex flex-wrap gap-2 max-xl:[&>*]:px-3">
            <Button disabled={!latest.data || deploying} onClick={() => latest.data && void startRedeploy(latest.data)}>
              <Icon name="refresh" />{deploying ? "Deploying…" : "Redeploy"}
            </Button>
            {url && (
              <a href={`https://${url}`} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline" })}>
                Visit <Icon name="arrow-up-right" />
              </a>
            )}
            <Link href={`/dashboard/projects/${project.id}/logs`} className={buttonVariants({ variant: "ghost" })}>
              <Icon name="scroll-text" />Logs
            </Link>
          </div>
        </div>
        {latest.data ? <LatestRelease deployment={latest.data} /> : !project.latest ? (
          <p className="surface-sunken rounded-xl p-5 text-sm text-muted-foreground">No deployments yet.</p>
        ) : latest.isError ? (
          <div role="alert" className="surface-sunken flex flex-wrap items-center justify-between gap-2 rounded-xl p-4 text-sm">
            Latest deployment unavailable
            <Button variant="outline" size="sm" onClick={() => latest.refetch()}>Try again</Button>
          </div>
        ) : <Skeleton className="h-48 rounded-xl" />}
      </div>
      <div className="surface-sunken border-t">
        <LiveSignal projectId={project.id} live={Boolean(url)} />
      </div>
    </section>
  )
}

function ReleaseHistory({ projectId }: { projectId: string }) {
  const { data, isPending, isError, refetch } = useDeployments({ project: [projectId], page: 1, pageSize: 5, sort: "-created" })
  return (
    <section className={panel}>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3.5">
        <h2 className="text-base font-medium tracking-tight">Recent deployments</h2>
        <Link href={`/dashboard/projects/${projectId}/deployments`} className="text-xs text-muted-foreground hover:text-foreground">View all →</Link>
      </div>
      {isPending ? <Skeleton className="m-4 h-36" /> : isError && !data ? (
        <div role="alert" className="flex items-center justify-between p-4 text-sm">
          History unavailable
          <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
        </div>
      ) : data?.items.length ? (
        <ol className="divide-y">
          {data.items.map(d => (
            <li key={d.id}>
              <Link href={deploymentHref(d)} className="flex min-w-0 items-center gap-3 px-4 py-3 text-xs hover:bg-muted/60">
                <div className="grid min-w-0 flex-1 grid-cols-1 gap-1">
                  <span className="truncate text-sm">{d.commit.message || shortSha(d.commit.sha)}</span>
                  <span className="truncate text-muted-foreground">{shortSha(d.commit.sha)} · {d.commit.branch} · {formatRelativeTime(d.createdAt)}</span>
                </div>
                {d.durationSeconds != null && <span className="hidden text-muted-foreground tabular-nums sm:block">{formatDuration(d.durationSeconds)}</span>}
                <span className="flex shrink-0 justify-end sm:w-28">
                  {d.live ? <span className="flex items-center gap-1.5 rounded-full bg-success/10 px-2.5 py-0.5 font-medium text-success"><StatusDot tone="success" motion="still" size="sm" />Live</span> :
                    <DeploymentStatus state={d.state} live={d.live} appearance="pill" />}
                </span>
                <Icon name="chevron-right" size="xs" className="hidden text-muted-foreground sm:block" />
              </Link>
            </li>
          ))}
        </ol>
      ) : <p className="p-4 text-sm text-muted-foreground">No deployments yet.</p>}
    </section>
  )
}

function Vital({ label, value, unit, values, color }: { label: string; value: string; unit?: string; values: number[]; color: ChartColor }) {
  return (
    <div className="surface-raised grid min-w-0 grid-cols-1 gap-2 rounded-xl p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xl tracking-tight tabular-nums sm:text-2xl">
        {value}
        {unit && <span className="ml-1 text-sm text-muted-foreground">{unit}</span>}
      </span>
      <Sparkline values={values} color={color} height={32} />
    </div>
  )
}

function Vitals({ projectId }: { projectId: string }) {
  const metrics = useProjectMetrics(projectId, "24h")
  const data = metrics.data
  const trafficAvailable = data?.traffic?.available !== false
  const hasRequests = trafficAvailable && (data?.summary.requests ?? 0) > 0
  const latencyBuckets = data?.series.filter((point) => point.requests > 0) ?? []
  const computeBuckets = data?.compute?.available ? data.series.filter((point) => point.samples !== 0) : []
  const latestMemory = computeBuckets.at(-1)?.memory
  const hasFullTrafficSeries = hasRequests && latencyBuckets.length === data?.series.length
  const hasFullComputeSeries = computeBuckets.length === data?.series.length
  return (
    <section className="grid min-w-0 grid-cols-1 content-start gap-3 rounded-2xl border border-border/70 bg-card p-4">
      <div className="flex items-end justify-between">
        <h2 className="text-base font-medium tracking-tight">
          Performance <span className="font-normal text-muted-foreground">· 24h</span>
        </h2>
        <Link href={`/dashboard/projects/${projectId}/metrics`} className="text-xs text-muted-foreground hover:text-foreground">
          Metrics →
        </Link>
      </div>
      {metrics.isPending ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-28 rounded-xl" />
          ))}
        </div>
      ) : data ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Vital label="Proxy requests" value={trafficAvailable ? formatCompact(data.summary.requests) : "—"} values={trafficAvailable ? data.series.map((point) => point.requests) : []} color="chart-1" />
            <Vital label="p95 latency" value={hasRequests ? String(data.summary.p95) : "—"} unit={hasRequests ? "ms" : undefined} values={hasFullTrafficSeries ? latencyBuckets.map((point) => point.p95) : []} color="chart-2" />
            <Vital label="Error rate" value={hasRequests ? formatPercent(data.summary.errorRate, 2) : "—"} values={hasFullTrafficSeries ? latencyBuckets.map((point) => point.errors / point.requests) : []} color="destructive" />
            <Vital label="Instance memory" value={latestMemory == null ? "—" : String(latestMemory)} unit={latestMemory == null ? undefined : data.memoryLimit > 0 ? `/ ${data.memoryLimit} MB` : "MB"} values={hasFullComputeSeries ? computeBuckets.map((point) => point.memory) : []} color="brand" />
          </div>
          {metrics.isRefetchError && <p role="status" className="text-xs text-muted-foreground">Refresh failed. Showing the last loaded metrics.</p>}
        </>
      ) : (
        <p role="status" className="text-xs text-muted-foreground">Metrics couldn’t be loaded.</p>
      )}
    </section>
  )
}

function Spec({ project }: { project: Project }) {
  const value = (text: string | number) => <span className="truncate px-2 text-[0.8125rem]" title={String(text)}>{text}</span>
  return (
    <section className="grid min-w-0 grid-cols-1 content-start gap-3 rounded-2xl border border-border/70 bg-card p-4">
      <div className="flex items-end justify-between">
        <h2 className="text-base font-medium tracking-tight">Configuration</h2>
        <Link href={`/dashboard/projects/${project.id}/settings`} className="text-xs text-muted-foreground hover:text-foreground">
          Settings →
        </Link>
      </div>
      <SettingsTable>
        <SettingRow label="Runtime">{value(project.config.runtimeVersion)}</SettingRow>
        <SettingRow label="Build">{value(project.config.buildCommand ?? "—")}</SettingRow>
        {project.config.port ? (
          <>
            <SettingRow label="Start">{value(project.config.startCommand ?? "—")}</SettingRow>
            <SettingRow label="Port">{value(project.config.port)}</SettingRow>
          </>
        ) : (
          <SettingRow label="Serve">{value("Static files at the edge")}</SettingRow>
        )}
        <SettingRow label="Variables">
          <Link href={`/dashboard/projects/${project.id}/environment`} className="px-2 text-[0.8125rem] hover:underline">
            {project.envCount} {project.envCount === 1 ? "variable" : "variables"} →
          </Link>
        </SettingRow>
      </SettingsTable>
    </section>
  )
}

export function ProjectOverview({ projectId }: { projectId: string }) {
  const query = useProject(projectId)
  return (
    <ProjectGate query={query}>
      {(project) => (
        <div className="grid grid-cols-1 gap-5">
          <Stage project={project} />
          <Vitals projectId={project.id} />
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <ReleaseHistory projectId={project.id} />
            <Spec project={project} />
          </div>
        </div>
      )}
    </ProjectGate>
  )
}

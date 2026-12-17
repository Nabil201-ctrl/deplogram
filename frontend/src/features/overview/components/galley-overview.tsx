"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"

import { cn } from "@/lib/utils"
import { formatBytes, formatCompact, formatNumber } from "@/lib/format"
import { ProjectCollection, ProjectViewToggle, useProjectView } from "@/features/projects/components/project-collection"
import { useViewer } from "@/features/auth/session"
import { useGitConnection } from "@/features/deploy/deploy"
import { useConnectGitHub } from "@/features/account/git"
import { useProjects, useWorkspaceTraffic, type ProjectSummary, type Traffic } from "@/features/projects/projects"
import { useUsage } from "@/features/usage/usage"
import { useRecentActivity } from "@/features/activity/activity"
import { ActivityItem } from "@/features/activity/components/activity-item"
import { deploymentStatusMeta } from "@/features/deployments/components/deployment-status"
import { TrafficMap } from "@/features/overview/components/traffic-map"
import type { WorldMapData } from "@/features/overview/world-map"
import { DeploymentWave } from "@/components/marketing/deployment-wave"
import { Icon } from "@/components/shared/icon"
import { StatusDot } from "@/components/shared/status-dot"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TickMeter } from "@/components/charts"
import { ErrorState } from "@/components/app-shell/error-state"
import { notify } from "@/components/feedback"

const welcomes = [
  { word: "Welcome back", language: "English", lang: "en" },
  { word: "Ẹ káàbọ̀", language: "Yoruba", lang: "yo" },
  { word: "Nnọọ", language: "Igbo", lang: "ig" },
  { word: "Sannu", language: "Hausa", lang: "ha" },
]

function Welcome({ projects }: { projects?: ProjectSummary[] }) {
  const { data: viewer } = useViewer()
  const first = viewer?.name?.trim().split(/\s+/)[0]
  // One greeting per day, stable throughout the visit.
  const [index, setIndex] = React.useState(0)
  React.useEffect(() => setIndex(Math.floor(Date.now() / 86400000) % welcomes.length), [])
  const { word, language, lang } = welcomes[index]
  const empty = projects?.length === 0
  return (
    <header className={cn("workspace-grid flex flex-wrap items-center justify-between gap-4 overflow-hidden px-5 py-7 sm:px-7 sm:py-9", empty ? "rounded-xl" : "rounded-t-2xl border-b")}>
      <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 -z-1 w-[68%] bg-[radial-gradient(ellipse_at_60%_120%,var(--brand),transparent_65%)] opacity-10" />
      <div className="pointer-events-none absolute inset-y-0 right-0 -z-1 w-[46%] opacity-40 sm:right-[15%] lg:opacity-65 [&>canvas]:h-full">
        <DeploymentWave />
      </div>
      <div className="grid min-w-0 gap-1">
        <h1 className="text-[1.65rem] leading-tight font-medium tracking-[-0.05em] [overflow-wrap:anywhere] sm:text-[2rem]">
          <span lang={lang} title={`Welcome in ${language}`}>{word}</span>{first && `, ${first}`}<span className="text-brand-ink">.</span>
        </h1>
        <p className="text-sm text-muted-foreground">
          {empty ? "Let’s get your first project online." : projects ? `${projects.length} ${projects.length === 1 ? "project" : "projects"} in your workspace` : "Workspace overview"}
        </p>
      </div>
      {!empty && (
        <Link href="/dashboard/new" className={buttonVariants()}>
          <Icon name="plus" /> New deployment
        </Link>
      )}
    </header>
  )
}

const moreClass = "inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
const panelClass = "min-w-0 rounded-2xl border border-border/70 bg-card"

function SectionTitle({ title, href, link }: { title: string; href: string; link: string }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b px-5 py-4">
      <h2 className="text-base font-medium tracking-tight">{title}</h2>
      <Link href={href} className={moreClass}>{link}<Icon name="arrow-right" size="xs" /></Link>
    </div>
  )
}

function Figures() {
  const { data, isPending, isError, refetch, isRefetching } = useUsage()
  if (isError && !data) return <ErrorState title="Usage unavailable" size="compact" onRetry={() => refetch()} retrying={isRefetching} />
  const requests = data?.periodRequests ?? data?.requests.reduce((a, d) => a + d.requests, 0)
  const days = data?.requests.slice(-30) ?? []
  const peak = Math.max(1, ...days.map(d => d.requests))
  const metrics = [
    { id: "active_deployments", label: "Live deployments", icon: "rocket" },
    { id: "build_minutes", label: "Build minutes", icon: "hammer" },
    { id: "bandwidth", label: "Bandwidth", icon: "network" },
    { id: "requests", label: "Requests this period", icon: "activity" },
  ] as const
  return (
    <section aria-label="Workspace usage" className="grid grid-cols-2 lg:grid-cols-4">
      {metrics.map(({ id, label, icon }) => {
        const metric = data?.limits.find(l => l.id === id)
        const format = metric?.unit === "bytes" ? formatBytes : formatNumber
        const value = metric ? format(metric.used) : id === "requests" && requests != null ? formatCompact(requests) : "—"
        return (
          <Link key={id} href="/dashboard/usage" className="group grid min-w-0 content-start gap-2 px-4 py-5 transition-colors hover:bg-muted/50 odd:border-r sm:px-6 lg:not-last:border-r max-lg:[&:nth-child(-n+2)]:border-b">
            <span className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
              <Icon name={icon} className="group-hover:text-brand-ink max-[370px]:hidden" />{label}
            </span>
            {isPending ? <Skeleton className="h-7 w-20" /> : (
              <span className="flex flex-wrap items-baseline gap-x-1.5 font-heading text-xl leading-7 font-medium tracking-tight tabular-nums sm:text-2xl">
                {value}
                {metric && metric.limit > 0 && <span className="font-sans text-xs font-normal tracking-normal text-muted-foreground">/ {format(metric.limit)}</span>}
              </span>
            )}
            {metric && metric.limit > 0 && (
              <TickMeter label={label} value={Math.max(0, Math.min(1, metric.used / metric.limit))} height={14} ticks={32} color="brand" showLabel={false} />
            )}
            {id === "requests" && days.length > 0 && (
              <span aria-hidden className="flex h-3.5 items-end gap-0.5">
                {days.map(day => <span key={day.date} className="flex-1 bg-brand/65 last:bg-brand" style={{ height: Math.max(1, 14 * day.requests / peak) }} />)}
              </span>
            )}
          </Link>
        )
      })}
    </section>
  )
}

function Attention({ projects }: { projects: ProjectSummary[] }) {
  const [expanded, setExpanded] = React.useState(false)
  const failed = projects.filter(p => deploymentStatusMeta(p.state).tone === "danger")
  const active = projects.filter(p => p.state === "QUEUED" || deploymentStatusMeta(p.state).tone === "progress")
  const items = [...failed, ...active]
  if (!items.length) return null

  return (
    <section aria-label="Deployment updates" className="divide-y border-b">
      {(expanded ? items : items.slice(0, 2)).map(p => {
        const { label, tone } = deploymentStatusMeta(p.state)
        const error = tone === "danger"
        return (
          <Link key={p.id} href={p.latest ? `/dashboard/projects/${p.id}/deployments/${p.latest.id}` : `/dashboard/projects/${p.id}`}
            className={cn("flex min-w-0 items-center gap-3 px-4 py-3 text-sm transition-colors sm:px-6",
              error ? "bg-destructive/5 hover:bg-destructive/10" : "bg-brand/4 hover:bg-brand/10")}>
            {error ? <Icon name="circle-alert" className="text-destructive" /> : (
              <span aria-hidden className="flex gap-0.5">
                {[0, 1, 2].map(i => <span key={i} className={cn("size-1 bg-brand", p.state !== "QUEUED" && "motion-safe:animate-pulse")} style={{ animationDelay: `${i * 200}ms` }} />)}
              </span>
            )}
            <span className="flex min-w-0 flex-1 flex-col gap-x-3 sm:flex-row sm:items-baseline">
              <span className={cn("shrink-0 font-medium", error ? "text-destructive" : "text-brand-ink")}>{label}</span>
              <span className="truncate font-medium" title={p.name}>{p.name}</span>
              <span className="hidden truncate text-muted-foreground lg:inline">{p.latest?.message}</span>
            </span>
            <span className="flex shrink-0 items-center gap-2 text-xs">
              <span className="max-[360px]:sr-only">{p.latest ? "View deployment" : "View project"}</span>
              <Icon name="arrow-right" size="xs" />
            </span>
          </Link>
        )
      })}
      {items.length > 2 && (
        <button type="button" className="w-full py-2 text-xs text-muted-foreground hover:bg-muted" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer updates" : `Show ${items.length - 2} more`}
        </button>
      )}
    </section>
  )
}

const RecentActivity = React.memo(function RecentActivity() {
  const { data, isPending, isError, refetch, isRefetching } = useRecentActivity(5)
  return (
    <section className={panelClass}>
      <SectionTitle title="Recent activity" href="/dashboard/activity" link="All activity" />
      {isPending ? (
        <div className="grid gap-4 p-5">
          {[0, 1, 2].map(i => <Skeleton key={i} className="h-10" />)}
        </div>
      ) : isError && !data ? (
        <ErrorState title="Activity unavailable" size="compact" onRetry={() => refetch()} retrying={isRefetching} />
      ) : data?.items.length ? (
        <ol className="relative grid grid-cols-1 gap-1 px-5 py-2 before:absolute before:top-8 before:bottom-8 before:left-9 before:w-px before:bg-border">
          {data.items.map(event => <ActivityItem key={event.id} event={event} compact />)}
        </ol>
      ) : <p className="p-5 text-sm text-muted-foreground">Deployments and project changes will appear here.</p>}
    </section>
  )
})

function Projects({ projects, history }: { projects: ProjectSummary[]; history: Map<string, number[]> }) {
  const layout = useProjectView()
  return (
    <section className={cn(panelClass, "flex flex-col")}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h2 className="text-base font-medium tracking-tight">Recent projects</h2>
        <div className="flex items-center gap-3">
          <ProjectViewToggle {...layout} />
          <Link className={moreClass} href="/dashboard/projects">All projects <Icon name="arrow-right" size="xs" /></Link>
        </div>
      </div>
      <div className={cn(projects.length >= 3 && "grid flex-1 grid-cols-1", layout.view === "cards" && "p-3")}>
        <ProjectCollection projects={projects} view={layout.view} history={history} />
      </div>
    </section>
  )
}

// Bin one traffic snapshot once for the chart and all visible project sparklines.
function trafficHistory(traffic: Traffic | undefined, projects: ProjectSummary[], now: number) {
  const totals = Array.from({ length: 60 }, () => ({ count: 0, errors: 0 }))
  const requests: Traffic["requests"] = []
  const history = new Map<string, number[]>()
  if (traffic) {
    for (const p of projects) history.set(p.id, Array(30).fill(0))
    for (const request of traffic.requests) {
      const age = Math.floor(now / 1000) - Math.floor(Date.parse(request.at) / 1000)
      if (!(age >= 0 && age < 60)) continue
      requests.push(request)
      const bucket = totals[59 - age]
      bucket.count++
      if (request.error) bucket.errors++
      const beats = history.get(request.projectId)
      if (beats && age < 30) beats[29 - age]++
    }
  }
  return { history, totals, minute: traffic && { ...traffic, requests } }
}

function WorkspaceFeed({ projects, map }: { projects: ProjectSummary[]; map: WorldMapData }) {
  const { data, dataUpdatedAt, isPending, isError, refetch, isRefetching } = useWorkspaceTraffic()
  const recent = React.useMemo(() => [...projects].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 4), [projects])
  const { history, totals, minute } = React.useMemo(() => trafficHistory(isError ? undefined : data, recent, dataUpdatedAt), [data, dataUpdatedAt, isError, recent])
  const cityCount = new Set(minute?.requests.map(r => r.city).filter(Boolean)).size
  const count = totals.reduce((sum, s) => sum + s.count, 0)
  const errors = totals.reduce((sum, s) => sum + s.errors, 0)
  const peak = Math.max(1, ...totals.map(s => s.count))

  return (
    <div className="@container/feed grid grid-cols-1 gap-5">
      <div className="grid grid-cols-1 gap-5 @min-[62rem]/feed:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <Projects projects={recent} history={history} />
        <section className={cn(panelClass, "flex flex-col overflow-hidden")}>
          <div className="flex min-h-[61px] flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
            <h2 className="flex items-center gap-2 text-base font-medium tracking-tight">
              <StatusDot tone={minute?.liveProjects ? "success" : "muted"} motion={minute?.liveProjects ? "live" : "still"} size="sm" />
              Live traffic
            </h2>
            {minute && <span className="text-xs text-muted-foreground">{minute.liveProjects} live · {cityCount} {cityCount === 1 ? "city" : "cities"}</span>}
          </div>
          {isPending ? <Skeleton className="m-5 h-28" /> : isError ? (
            <ErrorState title="Traffic unavailable" size="compact" onRetry={() => refetch()} retrying={isRefetching} />
          ) : (
            <>
              <TrafficMap map={map} traffic={minute} className="mx-auto my-auto w-full max-w-[34rem] px-4 py-3" />
              <div className="surface-sunken border-t px-4 pt-3 pb-2">
                <div className="mb-2 flex items-center justify-between text-xs tabular-nums">
                  <span>{formatNumber(count)} requests</span>
                  <span className={errors ? "text-destructive" : "text-muted-foreground"}>{formatNumber(errors)} errors</span>
                </div>
                <div className="relative flex h-14 items-end gap-[2px] bg-[linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:100%_50%]">
                  {count === 0 && <p className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">No requests in the last minute</p>}
                  {totals.map(({ count, errors }, i) => (
                    <span key={i} title={`${60-i}s ago · ${count} requests · ${errors} errors`} className="flex flex-1 flex-col bg-brand/80 [mask-image:repeating-linear-gradient(to_top,black_0_5px,transparent_5px_7px)]"
                      style={{ height: count ? Math.max(1, Math.round(count / peak * 8)) * 7 : 2, opacity: count ? 1 : 0.2 }}>
                      {errors > 0 && <span className="min-h-[7px] bg-destructive" style={{ height: `${100 * errors / count}%` }} />}
                    </span>
                  ))}
                </div>
                <div className="mt-2 flex justify-between font-mono text-[0.6875rem] text-muted-foreground"><span>−60s</span><span>−30s</span><span>Now</span></div>
              </div>
            </>
          )}
        </section>
      </div>
      <RecentActivity />
    </div>
  )
}

function GitSetup({ empty }: { empty: boolean }) {
  const connection = useGitConnection()
  const connect = useConnectGitHub()
  const connected = connection.data?.connected
  if (!empty && connected !== false) return null

  return (
    <section className={cn(panelClass, "flex flex-wrap items-center justify-between gap-4 p-5", empty && "workspace-grid flex-col justify-center px-6 py-14 text-center sm:py-20")}>
      <div className={cn("flex items-center gap-4", empty && "flex-col")}>
        {empty ? (
          <div aria-hidden className="flex items-center">
            <span className="grid size-14 place-items-center rounded-xl border bg-app-panel"><Icon name="github" size="lg" /></span>
            <span className="h-1 w-14 bg-[repeating-linear-gradient(90deg,var(--brand)_0_4px,transparent_4px_7px)] motion-safe:animate-[cable-flow_2s_linear_infinite]" />
            <Image src="/brand/deplogram-mascot.png" alt="" width={448} height={475} unoptimized className="w-24" />
          </div>
        ) : (
          <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-app-panel"><Icon name="github" size="md" /></span>
        )}
        <div className="grid gap-1.5">
          <h2 className={cn("font-medium tracking-tight", empty && "text-2xl")}>{empty ? "Deploy from GitHub" : "Connect GitHub"}</h2>
          <p className="max-w-md text-sm text-pretty text-muted-foreground">
            {empty ? "Choose a repository and branch. Deplogram detects your runtime, builds your app and gives you an HTTPS URL." : "Import a repository and deploy automatically on push."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {connection.isPending ? <Skeleton className="h-9 w-36 rounded-full" /> : connected === false ? (
          <Button loading={connect.isPending} variant={empty ? "default" : "outline"}
            onClick={() => connect.mutate(undefined, { onError: error => notify.error(error, { title: "Couldn’t reach GitHub" }) })}>
            Connect GitHub <Icon name="arrow-up-right" />
          </Button>
        ) : (
          <Link href="/dashboard/new" className={buttonVariants()}>New deployment <Icon name="arrow-right" /></Link>
        )}
        <Link href="/dashboard/settings/git" className={buttonVariants({ variant: "ghost" })}>Git settings</Link>
      </div>
    </section>
  )
}

export function GalleyOverview({ map }: { map: WorldMapData }) {
  const { data: projects, isPending, refetch, isRefetching } = useProjects()
  return (
    <div className="grid grid-cols-1 gap-5">
      <div className={panelClass}>
        <Welcome projects={projects} />
        {projects && projects.length > 0 && <Attention projects={projects} />}
        {projects?.length !== 0 && <Figures />}
      </div>
      {isPending ? <Skeleton className="h-64 rounded-xl" /> : !projects ? (
        <ErrorState title="Couldn’t load projects" onRetry={() => refetch()} retrying={isRefetching} />
      ) : (
        <>
          <GitSetup empty={!projects.length} />
          {projects.length > 0 && <WorkspaceFeed projects={projects} map={map} />}
        </>
      )}
    </div>
  )
}

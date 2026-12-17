"use client"

import * as React from "react"
import Link from "next/link"

import { cn } from "@/lib/utils"
import { formatRelativeTime, shortSha } from "@/lib/format"
import { runtimes } from "@/content/runtimes"
import type { ProjectSummary } from "@/features/projects/projects"
import { DeploymentStatus, deploymentStatusMeta } from "@/features/deployments/components/deployment-status"
import { Icon } from "@/components/shared/icon"

type View = "cards" | "list"
const preference = "deplogram:projects:view"

export function useProjectView() {
  const [view, setView] = React.useState<View>("cards")
  React.useEffect(() => {
    try {
      if (localStorage.getItem(preference) === "list") setView("list")
    } catch {
      // Storage can be disabled in private browsing.
    }
  }, [])

  function select(next: View) {
    setView(next)
    try {
      localStorage.setItem(preference, next)
    } catch {
      // Keep the selection usable for the current page.
    }
  }

  return { view, select }
}

export function ProjectViewToggle({ view, select }: ReturnType<typeof useProjectView>) {
  return (
    <div role="group" aria-label="Project layout" className="surface-sunken inline-flex shrink-0 gap-0.5 rounded-xl p-1">
      {(["cards", "list"] as const).map(mode => {
        const label = mode === "cards" ? "Card view" : "List view"
        return (
          <button key={mode} type="button" aria-label={label} title={label} aria-pressed={view === mode}
            onClick={() => select(mode)}
            className={cn("grid size-8 place-items-center rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring sm:size-7",
              view === mode ? "surface-raised text-foreground" : "text-muted-foreground hover:text-foreground")}>
            <Icon name={mode === "cards" ? "grid" : "list"} />
          </button>
        )
      })}
    </div>
  )
}

function History({ states }: { states: ProjectSummary["recent"] }) {
  const slots = states.slice(0, 10).reverse()
  const labels = slots.map(state => deploymentStatusMeta(state).label)
  const summary = slots.length ? "Recent deployments, oldest first. " + labels.join(", ") : "No deployments"
  return (
    <span className="flex shrink-0 items-center gap-[3px]" title={summary} aria-label={summary} role="img">
      {Array.from({ length: 10 - slots.length }, (_, i) => <span key={i} className="h-3 w-1.5 rounded-[2px] bg-foreground/10" />)}
      {slots.map((state, i) => (
        <span key={i} className={cn("h-3 w-1.5 rounded-[2px] last:h-4", {
          success: "bg-success/80", danger: "bg-destructive", progress: "bg-brand motion-safe:animate-pulse",
          muted: "bg-muted-foreground/60",
        }[deploymentStatusMeta(state).tone])} />
      ))}
    </span>
  )
}

function RequestBars({ beats }: { beats: number[] }) {
  const peak = Math.max(2, ...beats)
  const summary = `${beats.reduce((sum, n) => sum + n, 0)} requests in the last 30 seconds`
  return (
    <span className="flex h-6 min-w-0 flex-1 items-end gap-[2px]" role="img" title={summary} aria-label={summary}>
      {beats.map((n, i) => (
        <span key={i} className={cn("flex-1 rounded-t-[1px]", n ? "bg-brand/80" : "bg-foreground/15")}
          style={{ height: n ? Math.max(3, n / peak * 24) : 2 }} />
      ))}
    </span>
  )
}

function ProjectItem({ project, view, beats, compact }: {
  project: ProjectSummary
  view: View
  beats?: number[]
  compact: boolean
}) {
  const runtime = runtimes.find(r => r.id === project.runtime)
  const card = view === "cards"
  const latest = project.latest
  const summary = latest ? `${shortSha(latest.sha)} · ${latest.message}` : "No deployments yet"
  const time = <time dateTime={project.updatedAt} className="shrink-0 text-xs text-muted-foreground">{formatRelativeTime(project.updatedAt)}</time>
  const status = <DeploymentStatus state={project.state} live={latest?.live ?? Boolean(project.url)} appearance="pill" />
  const bars = beats ? <RequestBars beats={beats} /> : <History states={project.recent} />
  const identity = (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="surface-sunken grid size-9 shrink-0 place-items-center rounded-lg">
        <Icon name={runtime?.icon ?? "package"} size="md" label={runtime?.name ?? project.runtime} />
      </span>
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
        <h3 className="truncate text-sm font-medium tracking-tight group-hover:text-brand-ink">
          <Link href={`/dashboard/projects/${project.id}`} title={project.name}
            className="outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring">
            {project.name}
          </Link>
        </h3>
        {project.url ? (
          <a className="relative z-10 flex w-fit max-w-full items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
            href={`https://${project.url}`} target="_blank" rel="noreferrer" aria-label={`Visit ${project.url}`}>
            <span className="truncate">{project.url}</span><Icon name="arrow-up-right" size="xs" />
          </a>
        ) : <span className="truncate text-xs text-muted-foreground">{project.repository || "No live URL"}</span>}
      </div>
    </div>
  )
  if (!card) return (
    <article className="group relative flex min-w-0 items-center gap-3 px-3 py-4 transition-colors hover:bg-muted/60 @lg:px-5">
      <div className="min-w-0 flex-1">{identity}</div>
      <div className="hidden w-[26%] min-w-0 gap-1 text-xs @2xl:grid">
        <span className="truncate" title={summary}>{summary}</span>
        <span className="truncate text-muted-foreground">{project.branch}</span>
      </div>
      <span className="hidden w-24 items-center @xl:flex">{bars}</span>
      <span className="hidden w-16 text-right @md:block">{time}</span>
      <span className="flex shrink-0 justify-end @md:w-28">{status}</span>
    </article>
  )
  return (
    <article className="surface-raised group relative flex min-w-0 flex-col overflow-hidden rounded-xl transition-colors hover:border-brand/40">
      <div className="flex items-start justify-between gap-2 p-4 pb-3">{identity}{status}</div>
      <div className="mx-4 mb-3 flex min-w-0 flex-1 items-center gap-3">
        {compact && beats ? bars : (
          <>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={summary}>
              {latest && <span className="mr-1.5 text-foreground">{shortSha(latest.sha)}</span>}
              {latest?.message || (latest ? "Deployment" : summary)}
            </span>
            {bars}
          </>
        )}
      </div>
      <div className="surface-band mt-auto flex items-center gap-2 border-t border-border/60 px-4 py-2.5 text-xs text-muted-foreground">
        {!compact && <><Icon name="github" size="xs" /><span className="min-w-0 flex-1 truncate" title={project.repository}>{project.repository}</span></>}
        <span className={cn("flex min-w-0 items-center gap-1.5", compact ? "flex-1" : "max-w-[28%]")}>
          <Icon name="git-branch" size="xs" /><span className="truncate" title={project.branch}>{project.branch}</span>
        </span>
        {compact && latest && <span title={latest.message}>{shortSha(latest.sha)} ·</span>}
        {time}
      </div>
    </article>
  )
}

/** Overview shows live request history. The full directory shows deployment history. */
export function ProjectCollection({ projects, view, history }: {
  projects: ProjectSummary[]
  view: View
  history?: Map<string, number[]>
}) {
  return (
    <div className="@container grid min-w-0 grid-cols-1">
      <div className={cn("grid grid-cols-1",
        view === "list" ? "divide-y" : history
          ? "gap-3 @min-[34rem]:grid-cols-2"
          : "grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] gap-3")}>
        {projects.map(project => <ProjectItem key={project.id} project={project} view={view} compact={!!history} beats={history?.get(project.id)} />)}
      </div>
    </div>
  )
}

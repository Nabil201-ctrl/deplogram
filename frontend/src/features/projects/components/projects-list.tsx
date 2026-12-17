"use client"

import * as React from "react"
import Link from "next/link"

import { cn } from "@/lib/utils"
import { ProjectCollection, ProjectViewToggle, useProjectView } from "./project-collection"
import { useProjects, type ProjectSummary } from "@/features/projects/projects"
import { Icon } from "@/components/shared/icon"
import { Skeleton } from "@/components/ui/skeleton"
import { buttonVariants } from "@/components/ui/button"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"

type Filter = "all" | "live" | "working" | "failed"

const working = ["QUEUED", "BUILDING", "BUILT", "DEPLOYING"]
const failed = ["BUILD_FAILED", "DEPLOY_FAILED", "CRASHED"]
const matches: Record<Filter, (p: ProjectSummary) => boolean> = {
  all: () => true,
  live: (p) => Boolean(p.url),
  working: (p) => working.includes(p.state),
  failed: (p) => failed.includes(p.state),
}

function CardSkeleton() {
  return (
    <div className="surface-raised grid gap-4 rounded-2xl p-4">
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-xl" />
        <div className="grid flex-1 gap-1.5">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-44" />
        </div>
      </div>
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-3 w-full" />
    </div>
  )
}

/** Every project: filter by state, search by name or repository, open one. */
export function ProjectsList() {
  const { data, isPending, error, refetch } = useProjects()
  const layout = useProjectView()
  const [filter, setFilter] = React.useState<Filter>("all")
  const [query, setQuery] = React.useState("")
  const projects = data ?? []
  const q = query.trim().toLowerCase()
  const shown = projects.filter((p) => matches[filter](p) && (!q || p.name.toLowerCase().includes(q) || p.repository.toLowerCase().includes(q)))
  const tabs: [Filter, string][] = [
    ["all", "All"],
    ["live", "Live"],
    ["working", "Deploying"],
    ["failed", "Failed"],
  ]

  if (error && !data) return <ErrorState title="Projects didn't load." onRetry={() => refetch()} />

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter projects" className="surface-sunken flex min-h-9 max-w-full flex-wrap items-center gap-0.5 rounded-xl p-1 text-xs sm:text-sm">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={cn("inline-flex min-h-7 items-center gap-1.5 rounded-lg px-2 transition-colors sm:px-3",
                filter === id ? "surface-raised text-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              {label}<span className="text-xs text-muted-foreground tabular-nums max-[400px]:hidden">{isPending ? "–" : projects.filter(matches[id]).length}</span>
            </button>
          ))}
        </div>
        <div className="flex w-full items-center gap-3 sm:w-auto">
          <label className="relative flex min-w-0 flex-1 items-center sm:w-56">
            <Icon name="search" size="xs" className="pointer-events-none absolute left-3 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search projects"
              aria-label="Search projects"
              className="surface-sunken h-9 w-full rounded-xl pr-3 pl-9 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </label>
          <ProjectViewToggle {...layout} />
        </div>
      </div>

      {isPending ? (
        <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
          {Array.from({ length: 4 }, (_, i) => (
            <CardSkeleton key={i} />
          ))}
        </div>
      ) : projects.length === 0 ? (
        <EmptyState
          icon="folder"
          title="No projects yet."
          description="Import a repository and it becomes a project with its own URL."
          actions={
            <Link href="/dashboard/new" className={cn(buttonVariants())}>
              New deployment
            </Link>
          }
        />
      ) : shown.length === 0 ? (
        <EmptyState variant="plain" size="compact" icon="search" title="No projects match." description="Try another filter or search." />
      ) : (
        <div className={cn("min-w-0 rounded-2xl border border-border/70 bg-card", layout.view === "cards" && "p-3")}>
          <ProjectCollection projects={shown} view={layout.view} />
        </div>
      )}
    </div>
  )
}

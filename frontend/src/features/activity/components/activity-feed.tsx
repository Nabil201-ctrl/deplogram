"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { useActivity, type ActivityEvent, type ActivityFilter } from "@/features/activity/activity"
import { ActivityItem } from "@/features/activity/components/activity-item"
import { useProjects } from "@/features/projects/projects"
import { Segmented } from "@/components/shared/segmented"
import { Icon } from "@/components/shared/icon"
import { notify } from "@/components/feedback"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"

const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" })
const dayKey = (iso: string) => iso.slice(0, 10)

/** "Today", "Yesterday", else "Monday 12 October". */
function dayLabel(key: string) {
  const today = new Date().toISOString().slice(0, 10)
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  return key === today ? "Today" : key === yesterday ? "Yesterday" : dayFormat.format(new Date(`${key}T12:00:00Z`))
}

function ProjectFilter({ value, onChange }: { value?: string; onChange: (id?: string) => void }) {
  const { data: projects } = useProjects()
  const current = projects?.find((p) => p.id === value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="surface-sunken flex h-9 items-center gap-2 rounded-full border border-input px-3.5 text-sm outline-none transition-colors hover:border-border focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Icon name="folder" size="xs" className="text-muted-foreground" />
            <span className={cn("max-w-36 truncate", !current && "text-muted-foreground")}>{current?.name ?? "All projects"}</span>
            <Icon name="chevrons-up-down" size="xs" className="text-muted-foreground" />
          </button>
        }
      />
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onClick={() => onChange(undefined)}>
          All projects
          {!value && <Icon name="check" size="xs" className="ml-auto" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {projects?.map((p) => (
          <DropdownMenuItem key={p.id} onClick={() => onChange(p.id)}>
            <span className="truncate">{p.name}</span>
            {p.id === value && <Icon name="check" size="xs" className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function downloadAuditFile(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function csvCell(value: string | null | undefined) {
  const text = value ?? ""
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * The workspace's activity timeline grouped by day, newest first, with category/project filtering,
 * keyword search, and CSV/JSON audit log export.
 */
export function ActivityFeed() {
  const [filter, setFilter] = React.useState<ActivityFilter>("all")
  const [project, setProject] = React.useState<string | undefined>()
  const [search, setSearch] = React.useState("")
  const query = useActivity(filter, project)
  const allEvents = React.useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data])

  const events = React.useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return allEvents
    return allEvents.filter((event) => {
      const hay = [
        event.type,
        event.actor.name,
        event.project?.name,
        event.detail,
        event.deployment?.message,
        event.deployment?.sha,
        event.deployment?.branch,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
      return hay.includes(q)
    })
  }, [allEvents, search])

  // Events that weren't there on the previous render glide in.
  const seen = React.useRef<Set<string> | null>(null)
  const fresh = new Set(seen.current ? events.filter((e) => !seen.current!.has(e.id)).map((e) => e.id) : [])
  React.useEffect(() => {
    seen.current = new Set(events.map((e) => e.id))
  }, [events])

  const days = React.useMemo(() => {
    const groups: { key: string; events: ActivityEvent[] }[] = []
    for (const event of events) {
      const key = dayKey(event.at)
      const last = groups.at(-1)
      if (last?.key === key) last.events.push(event)
      else groups.push({ key, events: [event] })
    }
    return groups
  }, [events])

  const exportCsv = () => {
    const header = ["id", "timestamp", "type", "actor", "project", "branch", "sha", "detail"].join(",")
    const rows = events.map((e) =>
      [e.id, e.at, e.type, e.actor.name, e.project?.name, e.deployment?.branch, e.deployment?.sha, e.detail].map(csvCell).join(",")
    )
    downloadAuditFile([header, ...rows].join("\n"), `deplogram-activity-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv;charset=utf-8")
    notify.success(`Exported ${events.length} events as CSV`)
  }

  const exportJson = () => {
    downloadAuditFile(JSON.stringify(events, null, 2), `deplogram-activity-${new Date().toISOString().slice(0, 10)}.json`, "application/json")
    notify.success(`Exported ${events.length} events as JSON`)
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-border/70 bg-card px-3.5 py-2.5 sm:px-4">
        <Segmented
          label="Kind of activity"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All" },
            { value: "deploys", label: "Deploys" },
            { value: "changes", label: "Changes" },
            { value: "failures", label: "Failures" },
          ]}
        />
        <div className="ml-auto flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <label className="surface-sunken relative flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full border border-input px-3.5 sm:w-56 sm:flex-initial">
            <Icon name="search" size="xs" className="shrink-0 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setSearch("")}
              placeholder="Search activity…"
              aria-label="Search activity"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            {search && (
              <button type="button" aria-label="Clear search" onClick={() => setSearch("")} className="text-muted-foreground hover:text-foreground">
                <Icon name="x" size="xs" />
              </button>
            )}
          </label>
          <ProjectFilter value={project} onChange={setProject} />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" disabled={events.length === 0} />}>
              <Icon name="download" /> Export
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onClick={exportCsv}>
                <Icon name="file-text" /> Export CSV
              </DropdownMenuItem>
              <DropdownMenuItem onClick={exportJson}>
                <Icon name="braces" /> Export JSON
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {query.isPending ? (
        <div className="grid gap-2 rounded-2xl border border-border/70 bg-card p-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 py-2">
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-3 w-12" />
            </div>
          ))}
        </div>
      ) : query.error && !query.data ? (
        <ErrorState title="Activity didn't load." onRetry={() => query.refetch()} />
      ) : events.length === 0 ? (
        <EmptyState
          icon="activity"
          title="Nothing here yet."
          description={
            filter === "all" && !project && !search
              ? "Deployments, variable and settings changes show up here as they happen."
              : "Nothing matches these filters."
          }
          actions={
            (filter !== "all" || project || search) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setFilter("all")
                  setProject(undefined)
                  setSearch("")
                }}
              >
                Reset filters
              </Button>
            )
          }
        />
      ) : (
        <div className="grid gap-5">
          {days.map((day) => (
            <section key={day.key} className="grid gap-2">
              <h2 className="sticky top-14 z-10 -mx-1 flex items-center gap-3 bg-app-panel/90 px-1 py-1.5 text-xs font-medium text-muted-foreground backdrop-blur-sm">
                {dayLabel(day.key)}
                <span className="h-px flex-1 bg-border/70" />
                <span className="font-mono tabular-nums">{day.events.length}</span>
              </h2>
              <ol className="relative rounded-2xl border border-border/70 bg-card px-4 py-1.5 before:absolute before:top-5 before:bottom-5 before:left-8 before:w-px before:bg-border/80">
                {day.events.map((event) => (
                  <ActivityItem key={event.id} event={event} className={cn(fresh.has(event.id) && "animate-in duration-500 fade-in slide-in-from-top-2 ease-out-expo")} />
                ))}
              </ol>
            </section>
          ))}
          {query.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="outline" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                Load older activity
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

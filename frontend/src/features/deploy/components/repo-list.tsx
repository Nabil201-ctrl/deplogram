"use client"

import * as React from "react"
import Link from "next/link"

import { cn } from "@/lib/utils"
import { useGitConnection, useRepositories, type Repository } from "@/features/deploy/deploy"
import { useConnectGitHub, useSyncRepositories } from "@/features/account/git"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"
import { notify } from "@/components/feedback"

const INITIAL_VISIBLE = 5

/** Compact timestamp ("1h", "3d", or "Nov 16"). */
function compactDate(iso: string) {
  const timestamp = new Date(iso).getTime()
  if (!Number.isFinite(timestamp)) return "—"
  const minutes = Math.max(1, Math.round((Date.now() - timestamp) / 60_000))
  if (minutes < 60) return `${minutes}m`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`
  if (minutes < 60 * 24 * 7) return `${Math.round(minutes / 60 / 24)}d`
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(timestamp))
}

function splitRepo(fullName: string) {
  const slash = fullName.indexOf("/")
  if (slash === -1) return { owner: "", name: fullName }
  return { owner: fullName.slice(0, slash), name: fullName.slice(slash + 1) }
}

function RepoRow({
  repo,
  showOwner,
  onSelect,
}: {
  repo: Repository
  showOwner: boolean
  onSelect: () => void
}) {
  const { owner, name } = splitRepo(repo.fullName)
  return (
    <div
      role="option"
      aria-selected={false}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onSelect()
        }
      }}
      className="group flex min-w-0 cursor-pointer items-center gap-3.5 border-b border-border/50 px-4 py-3.5 transition-colors outline-none last:border-b-0 hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
    >
      <span className="surface-sunken flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors group-hover:text-foreground">
        <Icon name={repo.private ? "shield" : "github"} size="xs" />
      </span>

      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="min-w-0 truncate text-sm font-medium text-foreground">
          {showOwner && owner && <span className="font-normal text-muted-foreground">{owner}/</span>}
          {name}
        </span>
        {repo.private && (
          <Icon name="shield" size="xs" className="shrink-0 text-muted-foreground/75" aria-label="Private repository" />
        )}
        <span aria-hidden className="shrink-0 text-muted-foreground/45">·</span>
        <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
          {compactDate(repo.pushedAt ?? repo.updatedAt)}
        </span>
        {repo.projectId && (
          <span className="hidden items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-[0.6875rem] font-medium text-success sm:inline-flex">
            <span className="size-1.5 rounded-full bg-success" />
            Deployed
          </span>
        )}
      </div>

      <Button
        type="button"
        variant="inverted"
        size="sm"
        onClick={(e) => {
          e.stopPropagation()
          onSelect()
        }}
        className="shrink-0 px-4 text-xs"
      >
        Import
      </Button>
    </div>
  )
}

function ListSkeleton() {
  return (
    <div className="surface-raised overflow-hidden rounded-xl">
      {Array.from({ length: INITIAL_VISIBLE }, (_, i) => (
        <div key={i} className="flex items-center gap-3.5 border-b border-border/50 px-4 py-3.5 last:border-b-0">
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <Skeleton className="h-4 w-44" />
          <Skeleton className="ml-auto h-8 w-16 rounded-full" />
        </div>
      ))}
    </div>
  )
}

/**
 * Calm, single-layer Vercel-style repository list in Deplogram's depth tokens:
 * - Account switcher + search bar side by side (h-8 rounded-full, exact button height & radius)
 * - Clean single-line repository list (no nested cards, no URL bar)
 */
export function RepoList({ onSelect, className }: { onSelect: (repo: Repository) => void; className?: string }) {
  const [ownerFilter, setOwnerFilter] = React.useState<string>("all")
  const [query, setQuery] = React.useState("")
  const [q, setQ] = React.useState("")
  const [expanded, setExpanded] = React.useState(false)

  React.useEffect(() => {
    const id = window.setTimeout(() => setQ(query.trim()), 220)
    return () => window.clearTimeout(id)
  }, [query])

  const connection = useGitConnection()
  const connect = useConnectGitHub()
  const sync = useSyncRepositories()
  const repos = useRepositories(q)
  const syncStarted = React.useRef(false)

  const refreshRepositories = React.useCallback(() => {
    if (!connection.data?.connected || sync.isPending) return
    sync.mutate(undefined, {
      onError: (error) => notify.error(error, { title: "Couldn't refresh GitHub repositories" }),
    })
  }, [connection.data?.connected, sync.isPending, sync.mutate])

  React.useEffect(() => {
    if (connection.data?.connected && !syncStarted.current) {
      syncStarted.current = true
      refreshRepositories()
    }
  }, [connection.data?.connected, refreshRepositories])

  React.useEffect(() => {
    const onFocus = () => refreshRepositories()
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [refreshRepositories])

  const all = repos.data ?? []
  const activityTime = (repo: Repository) => Math.max(new Date(repo.pushedAt ?? "").getTime() || 0, new Date(repo.updatedAt).getTime() || 0)
  const sorted = React.useMemo(() => [...all].sort((a, b) => activityTime(b) - activityTime(a)), [all])

  const owners = React.useMemo(() => {
    const countsByOwner = new Map<string, number>()
    for (const repo of sorted) {
      const { owner } = splitRepo(repo.fullName)
      if (!owner) continue
      countsByOwner.set(owner, (countsByOwner.get(owner) ?? 0) + 1)
    }
    return [...countsByOwner.entries()].sort((a, b) => b[1] - a[1])
  }, [sorted])

  const shown = ownerFilter === "all" ? sorted : sorted.filter((repo) => splitRepo(repo.fullName).owner === ownerFilter)
  const hasActiveFilter = ownerFilter !== "all" || Boolean(q)
  const visible = expanded || hasActiveFilter ? shown : shown.slice(0, INITIAL_VISIBLE)
  const remaining = Math.max(0, shown.length - visible.length)

  const listRef = React.useRef<HTMLDivElement>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>("[role=option]") ?? [])]
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next =
      index === -1
        ? event.key === "ArrowDown"
          ? 0
          : items.length - 1
        : Math.min(items.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))
    items[next]?.focus()
    event.preventDefault()
  }

  if (!connection.isPending && !connection.data?.connected) {
    return (
      <EmptyState
        icon="github"
        title="Connect your GitHub account."
        description="Link GitHub to import repositories, detect runtimes automatically, and deploy on push."
        className={className}
        actions={
          <Button
            size="sm"
            loading={connect.isPending}
            onClick={() =>
              connect.mutate(undefined, {
                onError: (error) => notify.error(error, { title: "Couldn't reach GitHub" }),
              })
            }
          >
            <Icon name="github" />
            Connect GitHub
          </Button>
        }
      />
    )
  }

  const isBusy = sync.isPending || (repos.isFetching && !repos.isPending)

  return (
    <section aria-label="Import Git Repository" className={cn("grid gap-3.5", className)} onKeyDown={onKeyDown}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-medium tracking-tight text-foreground">Import Git Repository</h2>
        {connection.data?.connected && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={sync.isPending}
            onClick={refreshRepositories}
            aria-label="Refresh repositories"
            className="px-3 text-xs text-muted-foreground hover:text-foreground"
          >
            <Icon name="refresh" size="xs" />
            Refresh
          </Button>
        )}
      </div>

      {/* Account switcher + Search input — exact h-8 rounded-full button height & radius */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                disabled={owners.length <= 1}
                className="surface-sunken inline-flex h-8 w-full items-center justify-between gap-2 rounded-full border border-border/60 px-3.5 text-left text-sm text-foreground transition-colors outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-default disabled:opacity-80 sm:w-60"
              />
            }
          >
            <span className="flex min-w-0 items-center gap-2">
              <Icon name="github" size="xs" className="shrink-0 text-muted-foreground" />
              <span className="truncate font-mono text-xs">
                {ownerFilter === "all" ? (connection.data?.account ?? "All accounts") : ownerFilter}
              </span>
            </span>
            {owners.length > 1 && <Icon name="chevron-down" size="xs" className="shrink-0 text-muted-foreground" />}
          </DropdownMenuTrigger>
          {owners.length > 1 && (
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuItem onClick={() => setOwnerFilter("all")}>
                <span className="truncate">All accounts</span>
                <span className="ml-auto font-mono text-xs text-muted-foreground tabular-nums">{sorted.length}</span>
                {ownerFilter === "all" && <Icon name="check" size="xs" />}
              </DropdownMenuItem>
              {owners.map(([owner, count]) => (
                <DropdownMenuItem key={owner} onClick={() => setOwnerFilter(owner)}>
                  <span className="truncate font-mono text-xs">{owner}</span>
                  <span className="ml-auto font-mono text-xs text-muted-foreground tabular-nums">{count}</span>
                  {ownerFilter === owner && <Icon name="check" size="xs" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          )}
        </DropdownMenu>

        <label className="relative flex min-w-0 flex-1 items-center">
          <Icon name="search" size="xs" className="pointer-events-none absolute left-3.5 text-muted-foreground" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            aria-label="Search repositories"
            className="surface-sunken h-8 w-full rounded-full border border-border/60 pr-9 pl-9 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("")
                searchRef.current?.focus()
              }}
              aria-label="Clear search"
              className="absolute right-2.5 flex size-5 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
            >
              <Icon name="x" size="xs" />
            </button>
          )}
        </label>
      </div>

      {/* Single clean repository list */}
      <div className="relative overflow-hidden rounded-xl">
        {isBusy && (
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px] overflow-hidden">
            <div className="animate-scan h-full w-1/3 bg-brand motion-reduce:animate-none" />
          </div>
        )}

        {repos.isPending || connection.isPending ? (
          <ListSkeleton />
        ) : repos.error ? (
          <ErrorState size="compact" title="Repositories didn't load." onRetry={() => repos.refetch()} />
        ) : visible.length === 0 ? (
          <div className="surface-raised rounded-xl">
            <EmptyState
              variant="plain"
              size="compact"
              icon={hasActiveFilter ? "search" : "github"}
              title={hasActiveFilter ? "No repositories match." : "No repositories found."}
              description={
                hasActiveFilter
                  ? "Try a different search or clear your account filter."
                  : "Create a repository on GitHub, then refresh to import it."
              }
              actions={
                hasActiveFilter ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setOwnerFilter("all")
                      setQuery("")
                    }}
                  >
                    Clear filters
                  </Button>
                ) : (
                  <Button type="button" variant="outline" size="sm" loading={sync.isPending} onClick={refreshRepositories}>
                    <Icon name="refresh" size="xs" />
                    Refresh
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <div
            ref={listRef}
            role="listbox"
            aria-label="Repositories"
            className={cn("surface-raised overflow-hidden rounded-xl transition-opacity", isBusy && "opacity-75")}
          >
            {visible.map((repo) => (
              <RepoRow
                key={repo.id}
                repo={repo}
                showOwner={ownerFilter === "all" && owners.length > 1}
                onSelect={() => onSelect(repo)}
              />
            ))}
          </div>
        )}
      </div>

      {!hasActiveFilter && shown.length > INITIAL_VISIBLE && (
        <div className="flex justify-center">
          <Button type="button" variant="ghost" size="sm" onClick={() => setExpanded((e) => !e)} className="text-xs">
            {expanded ? "Show fewer repositories" : `Show ${remaining} more repositories`}
          </Button>
        </div>
      )}

      <p className="pt-1 text-center text-xs text-muted-foreground">
        Or write, preview, and deploy without a repository in{" "}
        <Link href="/dashboard/codepad" className="text-brand-ink hover:underline">
          CodePad
        </Link>
        .
      </p>
    </section>
  )
}

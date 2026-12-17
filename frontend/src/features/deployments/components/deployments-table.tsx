"use client"

import * as React from "react"

import Link from "next/link"

import { formatDuration, formatRelativeTime, shortSha } from "@/lib/format"
import { runtimes } from "@/content/runtimes"
import { isInProgress, useDeployments, type Deployment, type DeploymentTrigger } from "@/features/deployments/deployments"
import { useProjects } from "@/features/projects/projects"
import { DeploymentStatus, ElapsedTime } from "@/features/deployments/components/deployment-status"
import { deploymentHref, useDeploymentActions } from "@/features/deployments/components/use-deployment-actions"
import { Icon, type IconName } from "@/components/shared/icon"
import { StatusDot, type StatusTone } from "@/components/shared/status-dot"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/app-shell/empty-state"
import {
  DataTable,
  DataTableToolbar,
  useTableUrlState,
  type DataTableColumn,
  type FilterDefinition,
} from "@/components/data-table"

const PAGE_SIZE = 20

const triggerMeta: Record<DeploymentTrigger, { label: string; icon: IconName }> = {
  git: { label: "Git push", icon: "git-commit" },
  manual: { label: "Manual", icon: "user" },
  redeploy: { label: "Redeploy", icon: "refresh" },
  rollback: { label: "Rollback", icon: "undo" },
}

const runtimeIcon = (id: string): IconName => runtimes.find((r) => r.id === id)?.icon ?? "package"

function initials(name: string) {
  return name
    .split(" ")
    .map((part) => part[0])
    .slice(0, 2)
    .join("")
}

const statusDot = (tone: StatusTone) => <StatusDot tone={tone} size="sm" className="mx-[5px]" />

const baseFilters: FilterDefinition[] = [
  {
    id: "status",
    label: "Status",
    options: [
      { value: "running", label: "Running", leading: statusDot("success") },
      { value: "in_progress", label: "In progress", leading: statusDot("progress") },
      { value: "failed", label: "Failed", leading: statusDot("danger") },
    ],
  },
  {
    id: "trigger",
    label: "Trigger",
    options: (Object.keys(triggerMeta) as DeploymentTrigger[]).map((value) => ({ value, label: triggerMeta[value].label, icon: triggerMeta[value].icon })),
  },
  {
    id: "branch",
    label: "Branch",
    icon: "git-branch",
    options: [],
  },
]

/**
 * The first column owns the row link and stays visible at every breakpoint.
 * Filters and paging live in the URL.
 */
export function DeploymentsTable({ projectId }: { projectId?: string }) {
  const { data: projects } = useProjects()
  const { rowActions } = useDeploymentActions()

  const definitions = React.useMemo<FilterDefinition[]>(
    () =>
      projectId
        ? baseFilters
        : [
            {
              id: "project",
              label: "Project",
              icon: "folder",
              options: (projects ?? []).map((p) => ({ value: p.id, label: p.name, icon: runtimeIcon(p.runtime) })),
            },
            ...baseFilters,
          ],
    [projectId, projects]
  )

  const state = useTableUrlState({ filters: definitions, defaultSort: { key: "created", desc: true } })
  const query = useDeployments({
    q: state.search || undefined,
    status: state.filters.status,
    project: projectId ? [projectId] : state.filters.project,
    branch: state.filters.branch,
    trigger: state.filters.trigger,
    sort: state.sort ? `${state.sort.desc ? "-" : ""}${state.sort.key}` : undefined,
    page: state.page,
    pageSize: PAGE_SIZE,
  })

  // Include branches from older deployments and bookmarked filters as well as project defaults.
  const branches = new Set([
    ...(projects ?? []).filter((p) => projectId ? p.id === projectId : !state.filters.project?.length || state.filters.project.includes(p.id)).map((p) => p.branch),
    ...(query.data?.items ?? []).map((d) => d.commit.branch),
    ...(state.filters.branch ?? []),
  ])
  const filters = definitions.map((filter) => filter.id !== "branch" ? filter : {
    ...filter,
    options: [...branches].filter(Boolean).sort().map((value) => ({ value, label: value })),
  })

  const columns = React.useMemo<DataTableColumn<Deployment>[]>(
    () => [
      {
        id: "commit",
        header: "Commit",
        skeleton: "w-56",
        cell: (d) => (
          <span className="grid min-w-0 gap-1">
            <span className="truncate font-medium" title={d.commit.message}>{d.commit.message}</span>
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {!projectId && <span className="max-w-28 truncate sm:hidden">{d.projectName}</span>}
              <span className="hidden sm:inline" title={d.commit.sha}>{shortSha(d.commit.sha)}</span>
              <Icon name="git-branch" size="xs" className="shrink-0" />
              <span className="truncate">{d.commit.branch}</span>
            </span>
            <time dateTime={d.createdAt} className="text-xs text-muted-foreground md:hidden">{formatRelativeTime(d.createdAt)}</time>
          </span>
        ),
        className: "max-w-0 w-full",
      },
      ...(projectId
        ? []
        : [
            {
              id: "project",
              header: "Project",
              hideBelow: "sm" as const,
              className: "w-44",
              skeleton: "w-28",
              cell: (d: Deployment) => (
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="flex surface-raised size-8 shrink-0 items-center justify-center rounded-lg">
                    <Icon name={runtimeIcon(d.runtime)} size="sm" />
                  </span>
                  <span className="max-w-32 truncate font-medium" title={d.projectName}>{d.projectName}</span>
                </span>
              ),
            },
          ]),
      {
        id: "status",
        header: "Status",
        className: "w-32",
        skeleton: "w-24",
        cell: (d) => <DeploymentStatus state={d.state} live={d.live} appearance="pill" />,
      },
      {
        id: "duration",
        header: "Duration",
        sortKey: "duration",
        hideBelow: "lg",
        className: "w-28",
        skeleton: "w-16",
        cell: (d) => (
          <span className="text-sm tabular-nums">
            {d.durationSeconds != null ? formatDuration(d.durationSeconds) : isInProgress(d.state) ? <ElapsedTime since={d.createdAt} /> : "—"}
          </span>
        ),
      },
      {
        id: "trigger",
        header: "Trigger",
        hideBelow: "xl",
        className: "w-32",
        skeleton: "w-20",
        cell: (d) => (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <Icon name={triggerMeta[d.trigger].icon} size="xs" />
            {triggerMeta[d.trigger].label}
          </span>
        ),
      },
      {
        id: "created",
        header: "Created",
        hideBelow: "md",
        sortKey: "created",
        align: "end",
        className: "w-32",
        skeleton: "w-16",
        cell: (d) => (
          <span className="inline-flex items-center justify-end gap-2 text-muted-foreground">
            <time dateTime={d.createdAt} title={new Date(d.createdAt).toLocaleString()} className="whitespace-nowrap">
              {formatRelativeTime(d.createdAt)}
            </time>
            <span title={d.commit.author.name} className="hidden size-6 items-center justify-center rounded-full bg-muted text-[0.625rem] font-medium text-foreground sm:flex">
              {initials(d.commit.author.name)}
            </span>
          </span>
        ),
      },
      {
        id: "logs",
        header: "Logs",
        hideBelow: "lg",
        className: "w-14 text-center",
        skeleton: "w-6",
        cell: (d) => (
          <Link
            href={`${deploymentHref(d)}#logs`}
            aria-label={`View logs for ${d.commit.message}`}
            title="View logs"
            className="relative z-10 inline-grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon name="code" size="sm" />
          </Link>
        ),
      },
    ],
    [projectId]
  )

  return (
    <div className="grid gap-4">
      <DataTableToolbar state={state} filters={filters} searchPlaceholder="Search deployments…" />
      <DataTable
        caption="Deployments"
        columns={columns}
        data={query.data?.items}
        getRowId={(d) => d.id}
        rowHref={deploymentHref}
        rowLabel={(d) => `${d.projectName}: ${d.commit.message}`}
        rowActions={rowActions}
        isLoading={query.isPending}
        isFetching={query.isPlaceholderData}
        error={query.error}
        onRetry={() => query.refetch()}
        filtered={state.hasFilters}
        empty={<EmptyState variant="plain" icon="rocket" title="No deployments yet." description="Deployments appear here as soon as you deploy a project." />}
        emptyFiltered={
          <EmptyState
            variant="plain"
            size="compact"
            icon="search"
            title="No deployments match."
            description="Try a different search, or remove some filters."
            actions={
              <Button variant="outline" size="sm" onClick={state.clearFilters}>
                Clear filters
              </Button>
            }
          />
        }
        sort={state.sort}
        onSortChange={state.setSort}
        pagination={query.data ? { page: query.data.page, pageSize: query.data.pageSize, total: query.data.total, onPageChange: state.setPage } : undefined}
      />
    </div>
  )
}

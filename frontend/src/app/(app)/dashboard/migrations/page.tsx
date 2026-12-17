"use client"

import * as React from "react"
import Link from "next/link"

import { formatDate, formatRelativeTime } from "@/lib/format"
import { useDeleteMigration, useMigrations, type Migration } from "@/features/migrations/migrations"
import { Page, PageHeader } from "@/components/app-shell/page"
import { EmptyState } from "@/components/app-shell/empty-state"
import { DataTable, type DataTableColumn } from "@/components/data-table"
import { notify, useConfirm } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { StatusDot, type StatusMotion, type StatusTone } from "@/components/shared/status-dot"
import { Button, buttonVariants } from "@/components/ui/button"
import { ResourceFilters, ResourceToolbar } from "@/features/infrastructure/components/resource-ui"
import { TickMeter } from "@/components/charts"

const groups = [
  ["all", "All migrations"],
  ["active", "In progress"],
  ["review", "Needs review"],
  ["done", "Completed"],
  ["failed", "Failed"],
] as const
type Group = (typeof groups)[number][0]

function matches(status: Migration["status"], group: Group) {
  if (group === "all") return true
  if (status === "FAILED") return group === "failed"
  if (status === "COMPLETED") return group === "done"
  if (["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"].includes(status)) return group === "active"
  return group === "review"
}

function statusLabel(status: string): string {
  return status.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())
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

function progressFor(migration: Migration): number {
  if (migration.status === "COMPLETED") return 100
  return Math.max(0, Math.min(100, migration.progress ?? 0))
}

export default function MigrationsPage() {
  const { data, isPending, isFetching, error, refetch } = useMigrations()
  const deleteMigration = useDeleteMigration()
  const confirm = useConfirm()
  const [group, setGroup] = React.useState<Group>("all")
  const [query, setQuery] = React.useState("")
  const shown = data?.filter((m) => matches(m.status, group) &&
    [m.name, m.source.label, m.source.host, m.source.username].some((s) => s?.toLowerCase().includes(query.trim().toLowerCase()))
  )

  const columns = React.useMemo<DataTableColumn<Migration>[]>(
    () => [
      {
        id: "source",
        header: "Source",
        className: "max-w-0 w-full",
        skeleton: "w-48",
        cell: (migration) => (
          <span className="grid min-w-0 gap-0.5">
            <span className="truncate font-medium text-foreground">
              {migration.name || migration.source.label || migration.source.host}
            </span>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {migration.source.username}@{migration.source.host}:{migration.source.port}
            </span>
          </span>
        ),
      },
      {
        id: "status",
        header: "Status",
        className: "w-32 sm:w-48",
        skeleton: "w-28",
        cell: (migration) => (
          <span className="grid gap-0.5">
            <span className="inline-flex items-center gap-2 text-xs font-medium">
              <StatusDot tone={statusTone(migration.status)} motion={statusMotion(migration.status)} size="sm" />
              {statusLabel(migration.status)}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              <span className="md:hidden">{progressFor(migration)}% · </span>{statusLabel(migration.stage)}
            </span>
          </span>
        ),
      },
      {
        id: "progress",
        header: "Progress",
        align: "end",
        className: "w-36",
        hideBelow: "md",
        skeleton: "w-24",
        cell: (migration) => {
          const pct = progressFor(migration)
          return (
            <div className="ml-auto flex items-center justify-end gap-2.5">
              <TickMeter value={pct / 100} color={migration.status === "COMPLETED" ? "chart-1" : "brand"} label="Migration progress" showLabel={false} height={14} ticks={18} className="min-w-0 flex-1" />
              <span className="w-8 text-right font-mono text-xs tabular-nums text-muted-foreground">{pct}%</span>
            </div>
          )
        },
      },
      {
        id: "created",
        header: "Created",
        align: "end",
        className: "w-32",
        hideBelow: "sm",
        skeleton: "w-20",
        cell: (migration) => (
          <time
            dateTime={migration.createdAt}
            title={migration.createdAt ? formatDate(migration.createdAt.slice(0, 10)) : undefined}
            className="whitespace-nowrap text-xs text-muted-foreground"
          >
            {migration.createdAt ? formatRelativeTime(migration.createdAt) : "—"}
          </time>
        ),
      },
    ],
    [],
  )

  return (
    <Page>
      <PageHeader
        title="Migrations"
        description="Move applications and databases to Deplogram. Review the plan before copying data and verify the destination before switching traffic."
        actions={
          <Link href="/dashboard/migrations/new" className={buttonVariants()}>
            <Icon name="plus" /> New migration
          </Link>
        }
      />
      <ResourceFilters<Group>
        label="Filter migrations"
        items={groups.map(([id, label]) => ({ id, label, count: data?.filter((m) => matches(m.status, id)).length }))}
        value={group}
        onChange={setGroup}
      />
      <ResourceToolbar label="Search migrations" placeholder="Search name, host or user" value={query} onChange={setQuery}>
        <Link href="/dashboard/instances" className={buttonVariants({ variant: "outline", size: "sm" })}>
          <Icon name="server" size="xs" /> View instances
        </Link>
      </ResourceToolbar>
      <DataTable
        caption="Migrations"
        columns={columns}
        data={shown}
        getRowId={(m) => m.id}
        rowHref={(m) => `/dashboard/migrations/${m.id}`}
        rowLabel={(m) => m.name || m.source.label || m.source.host}
        isLoading={isPending}
        isFetching={isFetching}
        error={error}
        onRetry={() => refetch()}
        skeletonRows={4}
        rowActions={(migration) => [
          {
            label: "Open migration",
            icon: "arrow-up-right",
            href: `/dashboard/migrations/${migration.id}`,
          },
          {
            label: "Delete migration",
            icon: "trash",
            destructive: true,
            separated: true,
            onSelect: () =>
              void confirm({
                tone: "destructive",
                title: `Delete “${migration.name || migration.source.label || migration.source.host}”?`,
                description: "This removes the migration record and any temporary files. Your source server and destination instance are not changed.",
                details: (
                  <span className="font-mono">
                    {migration.source.username}@{migration.source.host}:{migration.source.port}
                  </span>
                ),
                confirmLabel: "Delete migration",
                action: async () => {
                  await deleteMigration.mutateAsync(migration.id)
                  notify.success("Migration deleted")
                },
              }),
          },
        ]}
        empty={data?.length ? (
          <EmptyState variant="plain" size="compact" icon="search" title="No matching migrations" actions={
            <Button variant="outline" onClick={() => { setQuery(""); setGroup("all") }}>Clear filters</Button>
          } />
        ) : (
          <EmptyState
            variant="plain"
            size="compact"
            icon="arrow-up-right"
            title="No migrations yet."
            description="Start a migration to inventory an existing server and see what can move into your workspace."
            actions={
              <Link href="/dashboard/migrations/new" className={buttonVariants({ variant: "outline" })}>
                <Icon name="plus" /> New migration
              </Link>
            }
          />
        )}
      />
    </Page>
  )
}

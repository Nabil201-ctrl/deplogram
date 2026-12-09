"use client"

import * as React from "react"
import Link from "next/link"

import { cn } from "@/lib/utils"
import { formatDate, formatRelativeTime } from "@/lib/format"
import { useDeleteMigration, useMigrations, type Migration } from "@/features/migrations/migrations"
import { Page, PageHeader } from "@/components/app-shell/page"
import { EmptyState } from "@/components/app-shell/empty-state"
import { DataTable, type DataTableColumn } from "@/components/data-table"
import { notify, useConfirm } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { StatusDot, type StatusMotion, type StatusTone } from "@/components/shared/status-dot"
import { buttonVariants } from "@/components/ui/button"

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
        className: "w-48",
        skeleton: "w-28",
        cell: (migration) => (
          <span className="grid gap-0.5">
            <span className="inline-flex items-center gap-2 text-xs font-medium">
              <StatusDot tone={statusTone(migration.status)} motion={statusMotion(migration.status)} size="sm" />
              {statusLabel(migration.status)}
            </span>
            <span className="truncate text-[0.6875rem] text-muted-foreground">{statusLabel(migration.stage)}</span>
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
              <div className="surface-sunken h-1.5 w-20 overflow-hidden rounded-full">
                <div
                  className={cn(
                    "h-full rounded-full transition-all duration-500",
                    migration.status === "FAILED" ? "bg-destructive" : migration.status === "COMPLETED" ? "bg-success" : "bg-brand",
                  )}
                  style={{ width: `${pct}%` }}
                />
              </div>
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
        description="Move an existing server into Deplogram. We connect over SSH, run a read-only inventory, and only cut over when you confirm."
        actions={
          <Link href="/dashboard/migrations/new" className={buttonVariants()}>
            <Icon name="plus" /> New migration
          </Link>
        }
      />

      <DataTable
        caption="Migrations"
        columns={columns}
        data={data}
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
        empty={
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
        }
      />
    </Page>
  )
}

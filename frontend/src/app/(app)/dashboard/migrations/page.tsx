"use client"

import * as React from "react"
import { useState } from "react"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { StatusDot } from "@/components/shared/status-dot"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { useMigrations, useDeleteMigration, type Migration } from "@/features/migrations/migrations"
import { formatDate } from "@/lib/format"
import { notify } from "@/components/feedback"

const ACTIVE_STATUSES = new Set(["DISCOVERING", "ASSESSING", "QUEUED", "RUNNING"])

function statusLabel(status: string): string {
  return status.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())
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

function progressFor(migration: Migration): number {
  if (migration.status === "COMPLETED") return 100
  return Math.max(0, Math.min(100, migration.progress ?? 0))
}

export default function MigrationsPage() {
  const { data, isPending, error, refetch } = useMigrations()
  const deleteMigration = useDeleteMigration()
  const [pendingDeleteId, setPendingDeleteId] = React.useState<string | null>(null)

  const migrations: Migration[] = data ?? []

  const confirmDelete = async () => {
    if (!pendingDeleteId) return
    try {
      await deleteMigration.mutateAsync(pendingDeleteId)
      notify.success("Migration deleted")
      void refetch()
    } catch (err) {
      notify.error(err instanceof Error ? err : new Error(String(err)), { title: "We couldn't delete that migration." })
    } finally {
      setPendingDeleteId(null)
    }
  }

  return (
    <Page>
      <PageHeader
        title="Migrations"
        description="Move a server into Deplogram. We connect over SSH, take a read-only inventory, show you exactly what will move, and only cut over when you confirm."
        actions={
          <Link href="/dashboard/migrations/new" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
            New migration
          </Link>
        }
      />

      {isPending ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : error ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {error instanceof Error ? error.message : String(error)}
        </div>
      ) : migrations.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center">
          <Icon name="arrow-up-right" className="mx-auto mb-2 text-muted-foreground" size="lg" />
          <p className="text-sm font-medium">No migrations yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Start a migration to inventory an existing server and see what can be moved into your workspace.</p>
          <Link href="/dashboard/migrations/new" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
            New migration
          </Link>
        </div>
      ) : (
        <div className="rounded-lg border border-border/60 overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="h-12 px-4 text-left text-xs font-medium text-muted-foreground">Source</TableHead>
                <TableHead className="h-12 px-4 text-left text-xs font-medium text-muted-foreground">Status</TableHead>
                <TableHead className="h-12 px-4 text-left text-xs font-medium text-muted-foreground">Stage</TableHead>
                <TableHead className="h-12 px-4 text-right text-xs font-medium text-muted-foreground">Progress</TableHead>
                <TableHead className="h-12 px-4 text-left text-xs font-medium text-muted-foreground">Created</TableHead>
                <TableHead className="h-12 px-4 text-right text-xs font-medium text-muted-foreground">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {migrations.map((migration) => (
                <TableRow key={migration.id}>
                  <TableCell className="px-4 py-3">
                    <Link href={`/dashboard/migrations/${migration.id}`} className="grid gap-0.5">
                      <span className="font-medium text-foreground">{migration.name || migration.source.label || migration.source.host}</span>
                      <span className="font-mono text-xs text-muted-foreground">{migration.source.username}@{migration.source.host}:{migration.source.port}</span>
                    </Link>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <span className="inline-flex items-center gap-2 text-xs">
                      <StatusDot tone={statusTone(migration.status)} motion={statusMotion(migration.status)} />
                      {statusLabel(migration.status)}
                    </span>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-xs text-muted-foreground">{migration.stage.replace(/_/g, " ").toLowerCase()}</TableCell>
                  <TableCell className="px-4 py-3 text-right">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-brand" style={{ width: `${progressFor(migration)}%` }} />
                      </div>
                      <span className="text-xs tabular-nums text-muted-foreground">{progressFor(migration)}%</span>
                    </div>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-xs text-muted-foreground">{migration.createdAt ? formatDate(migration.createdAt) : "—"}</TableCell>
                  <TableCell className="px-4 py-3 text-right">
                    <div className="flex items-center gap-2">
                      <Link href={`/dashboard/migrations/${migration.id}`} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
                        Open
                      </Link>
                      <Button
                        size="xs"
                        variant="destructive"
                        onClick={() => setPendingDeleteId(migration.id)}
                        disabled={deleteMigration.isPending}
                        className="h-7 px-2"
                      >
                        Delete
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {pendingDeleteId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm" onClick={() => setPendingDeleteId(null)}>
          <div className="rounded-lg border border-border/60 bg-card p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-2 text-base font-medium">Delete this migration?</h3>
            <p className="mb-4 text-sm text-muted-foreground">This removes the migration record and any temporary files. The source server and destination instance are not changed.</p>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setPendingDeleteId(null)}>Cancel</Button>
              <Button size="sm" variant="destructive" onClick={confirmDelete} disabled={deleteMigration.isPending}>
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}
    </Page>
  )
}

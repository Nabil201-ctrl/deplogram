"use client"

import * as React from "react"

import { formatBytes, formatPercent } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useUsage } from "@/features/usage/usage"
import { Badge } from "@/components/ui/badge"
import { TickMeter, SegmentedMeter } from "@/components/charts"
import { PLAN_CATALOG } from "@/lib/plans"

/** Shows storage usage vs the workspace plan limit, with a bar and per-kind breakdown. */
export function StorageUsageBar({ className }: { className?: string }) {
  const { data } = useUsage()

  const storageLimit = data?.limits.find((l) => l.id === "storage")
  const storageByKind = data?.storageByKind ?? []

  if (!data || !storageLimit) return null

  const used = storageLimit.used
  const limit = storageLimit.limit
  const ratio = limit > 0 ? used / limit : 0

  return (
    <div className={cn("border border-border/60 rounded-xl bg-card p-4", className)}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Build artifact storage</h3>
          <Badge
            variant={ratio >= 1 ? "destructive" : ratio >= 0.8 ? "secondary" : "secondary"}
            className="text-xs px-2 py-1"
          >
            {formatPercent(ratio, 0)} used
          </Badge>
        </div>
        <TickMeter
          value={ratio}
          color={ratio >= 1 ? "destructive" : ratio >= 0.8 ? "chart-2" : "chart-1"}
          label={`${formatBytes(used)} of ${formatBytes(limit)}`}
          className="h-3"
        />
        {storageByKind.length > 0 && (
          <div className="mt-2">
            <SegmentedMeter
              segments={storageByKind.map((s) => ({ key: s.kind, label: s.kind.charAt(0).toUpperCase() + s.kind.slice(1), value: s.bytes }))}
              format={(v) => formatBytes(v)}
            />
          </div>
        )}
      </div>
    </div>
  )
}

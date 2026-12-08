"use client"

import * as React from "react"

import { formatBytes, formatPercent } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useUsage } from "@/features/usage/usage"
import { Badge } from "@/components/ui/badge"
import { TickMeter, SegmentedMeter } from "@/components/charts"
import { PLAN_CATALOG } from "@/lib/plans"

/** Shows storage usage vs the workspace plan limit, split into build artifact storage and object storage. */
export function StorageUsageBar({ className }: { className?: string }) {
  const { data } = useUsage()

  const buildArtifactLimit = data?.limits.find((l) => l.id === "build_artifact_storage")
  const objectLimit = data?.limits.find((l) => l.id === "object_storage")
  const storageByKind = data?.storageByKind ?? []

  if (!data) return null

  const buildUsed = buildArtifactLimit?.used ?? 0
  const buildLimit = buildArtifactLimit?.limit ?? 0
  const buildRatio = buildLimit > 0 ? buildUsed / buildLimit : 0

  const objectUsed = objectLimit?.used ?? 0
  const objectLimitVal = objectLimit?.limit ?? 0
  const objectRatio = objectLimitVal > 0 ? objectUsed / objectLimitVal : 0

  return (
    <div className={cn("border border-border/60 rounded-xl bg-card p-4", className)}>
      <div className="flex flex-col gap-3">
        {/* Build artifact storage */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Build artifact storage</h3>
            <Badge
              variant={buildRatio >= 1 ? "destructive" : buildRatio >= 0.8 ? "secondary" : "secondary"}
              className="text-xs px-2 py-1"
            >
              {formatPercent(buildRatio, 0)} used
            </Badge>
          </div>
          <TickMeter
            value={buildRatio}
            color={buildRatio >= 1 ? "destructive" : buildRatio >= 0.8 ? "chart-2" : "chart-1"}
            label={`${formatBytes(buildUsed)} of ${formatBytes(buildLimit)}`}
            className="h-3"
          />
        </div>

        {/* Object storage */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Object storage</h3>
            <Badge
              variant={objectRatio >= 1 ? "destructive" : objectRatio >= 0.8 ? "secondary" : "secondary"}
              className="text-xs px-2 py-1"
            >
              {formatPercent(objectRatio, 0)} used
            </Badge>
          </div>
          <TickMeter
            value={objectRatio}
            color={objectRatio >= 1 ? "destructive" : objectRatio >= 0.8 ? "chart-2" : "chart-1"}
            label={`${formatBytes(objectUsed)} of ${formatBytes(objectLimitVal)}`}
            className="h-3"
          />
        </div>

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

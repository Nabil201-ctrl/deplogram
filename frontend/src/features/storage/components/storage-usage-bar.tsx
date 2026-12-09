"use client"

import * as React from "react"

import { formatBytes, formatPercent } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useUsage } from "@/features/usage/usage"
import { SegmentedMeter, UsageMeter, limitTone } from "@/components/charts"

function StorageMeter({ title, used, limit }: { title: string; used: number; limit: number }) {
  const ratio = limit > 0 ? used / limit : 0
  const tone = limitTone(ratio)
  return (
    <div className="surface-raised grid gap-3 rounded-xl p-3.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-foreground">{title}</h3>
        <span className={cn("surface-sunken rounded-full px-2 py-0.5 font-mono text-[0.6875rem] tabular-nums", ratio >= 0.8 ? tone.text : "text-muted-foreground")}>
          {formatPercent(ratio, 0)} used
        </span>
      </div>
      <UsageMeter used={used} limit={limit} label={title} />
      <p className="font-mono text-xs text-muted-foreground tabular-nums">
        <span className="text-foreground">{formatBytes(used)}</span> of {limit > 0 ? formatBytes(limit) : "—"}
      </p>
    </div>
  )
}

/** Shows storage usage vs the workspace plan limit, split into build artifact storage and object storage. */
export function StorageUsageBar({ className }: { className?: string }) {
  const { data } = useUsage()

  if (!data) return null

  const buildArtifactLimit = data.limits.find((l) => l.id === "build_artifact_storage")
  const objectLimit = data.limits.find((l) => l.id === "object_storage")
  const storageByKind = (data.storageByKind ?? []).filter((s) => s.bytes > 0)

  return (
    <div className={cn("grid gap-3 rounded-2xl border border-border/70 bg-card p-3", className)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <StorageMeter title="Build artifact storage" used={buildArtifactLimit?.used ?? 0} limit={buildArtifactLimit?.limit ?? 0} />
        <StorageMeter title="Object storage" used={objectLimit?.used ?? 0} limit={objectLimit?.limit ?? 0} />
      </div>

      {storageByKind.length > 0 && (
        <div className="surface-raised rounded-xl p-3.5">
          <SegmentedMeter
            segments={storageByKind.map((s) => ({
              key: s.kind,
              label: s.kind.charAt(0).toUpperCase() + s.kind.slice(1),
              value: s.bytes,
            }))}
            format={(v) => formatBytes(v)}
          />
        </div>
      )}
    </div>
  )
}

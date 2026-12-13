"use client"

import { formatStorageBytes, formatPercent } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useUsage, type UsageLimit } from "@/features/usage/usage"
import { UsageMeter, limitTone } from "@/components/charts"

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
        <span className="text-foreground">{formatStorageBytes(used)}</span> of {formatStorageBytes(limit)}
      </p>
    </div>
  )
}

export function StorageLimitMeters({ limits, className }: { limits: UsageLimit[]; className?: string }) {
  return (
    <div className={cn("grid gap-3", className)}>
      {([
        ["build_artifact_storage", "Build artifact storage"],
        ["object_storage", "Object storage"],
      ] as const).map(([id, title]) => {
        const limit = limits.find((entry) => entry.id === id)
        return limit
          ? <StorageMeter key={id} title={title} used={limit.used} limit={limit.limit} />
          : <p key={id} className="self-center text-xs text-muted-foreground">{title} usage is unavailable.</p>
      })}
    </div>
  )
}

export function StorageUsageBar({ className }: { className?: string }) {
  const { data } = useUsage()
  return data ? (
    <StorageLimitMeters
      limits={data.limits}
      className={cn("rounded-2xl border border-border/70 bg-card p-3 sm:grid-cols-2", className)}
    />
  ) : null
}

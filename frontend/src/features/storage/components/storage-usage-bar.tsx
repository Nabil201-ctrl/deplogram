"use client"

import Link from "next/link"

import { formatPercent, formatStorageBytes } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useUsage, type UsageLimit } from "@/features/usage/usage"
import { UsageMeter, limitTone } from "@/components/charts"
import { Icon } from "@/components/shared/icon"
import { Skeleton } from "@/components/ui/skeleton"

function StorageMeter({ title, used, limit, hint }: { title: string; used: number; limit: number; hint?: string }) {
  const ratio = limit > 0 ? used / limit : 0
  const tone = limitTone(ratio)
  const free = Math.max(0, limit - used)
  return (
    <div className="grid min-w-0 gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[0.8125rem] font-medium text-foreground">{title}</h3>
          {hint && <p className="truncate text-[0.6875rem] text-muted-foreground">{hint}</p>}
        </div>
        <span className={cn("shrink-0 text-xs tabular-nums", ratio >= 0.8 ? tone.text : "text-muted-foreground")}>
          {formatPercent(ratio, 0)} used
        </span>
      </div>
      <UsageMeter used={used} limit={limit} label={title} className="h-3 rounded-none [mask-image:repeating-linear-gradient(90deg,black_0_4px,transparent_4px_6px)] [&>div]:rounded-none" />
      <div className="flex items-baseline justify-between gap-2 font-mono text-xs text-muted-foreground tabular-nums">
        <span>
          <span className={cn("text-foreground", ratio >= 0.8 && tone.text)}>{formatStorageBytes(used, 2)}</span> of {formatStorageBytes(limit)}
        </span>
        <span className="text-[0.6875rem]">{formatStorageBytes(free)} free</span>
      </div>
    </div>
  )
}

export function StorageLimitMeters({ limits, className }: { limits: UsageLimit[]; className?: string }) {
  return (
    <div className={cn("grid gap-5", className)}>
      {([
        ["object_storage", "Object storage", "Files and folders"],
        ["build_artifact_storage", "Build artifacts", "Deployment outputs"],
      ] as const).map(([id, title, hint]) => {
        const limit = limits.find((entry) => entry.id === id)
        return limit ? (
          <StorageMeter key={id} title={title} used={limit.used} limit={limit.limit} hint={hint} />
        ) : (
          <p key={id} className="self-center text-xs text-muted-foreground">
            {title} usage is unavailable.
          </p>
        )
      })}
    </div>
  )
}

export function StorageUsageBar({ compact = false }: { compact?: boolean }) {
  const { data, isPending } = useUsage()
  const visibility = compact ? "lg:hidden" : "hidden lg:block"

  if (isPending) return <Skeleton className={cn(compact ? "h-12" : "h-60", "rounded-2xl", visibility)} />
  if (!data) return null

  const storage = data.limits.find((limit) => limit.id === "object_storage")
  const card = cn("overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm", visibility)
  const content = (
    <>
      <StorageLimitMeters limits={data.limits} className="p-4" />
      <Link href="/dashboard/usage" className="flex items-center justify-between border-t border-border/65 px-4 py-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground">
        Usage &amp; limits <Icon name="arrow-right" size="xs" />
      </Link>
    </>
  )

  if (compact) {
    return (
      <details className={cn(card, "group/quota")}>
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 text-xs [&::-webkit-details-marker]:hidden">
          <Icon name="database" size="xs" />
          <span className="font-medium">{storage ? "Object storage" : "Workspace usage"}</span>
          <span className="ml-auto text-muted-foreground tabular-nums">
            {storage && `${formatStorageBytes(storage.used)} / ${formatStorageBytes(storage.limit)}`}
          </span>
          <Icon name="chevron-down" size="xs" className="group-open/quota:rotate-180" />
        </summary>
        {content}
      </details>
    )
  }

  return (
    <section aria-label="Storage quotas" className={card}>
      <h2 className="surface-band flex items-center gap-2 border-b border-border/65 px-4 py-3 text-sm font-medium">
        <Icon name="database" size="xs" /> Workspace usage
      </h2>
      {content}
    </section>
  )
}

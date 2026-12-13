"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { formatBytes, formatCompact, formatNumber, formatPercent, formatStorageBytes } from "@/lib/format"
import { StorageLimitMeters } from "@/features/storage/components/storage-usage-bar"
import { useUsage, useInfrastructureUsage, type Usage, type UsageLimit } from "@/features/usage/usage"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/app-shell/error-state"
import {
  AreaTimeSeries,
  BarTimeSeries,
  ChartCard,
  ChartLegend,
  Delta,
  DotProgressList,
  Heatmap,
  Stat,
  StatGroup,
  TickGauge,
  TickMeter,
  UsageMeter,
  limitTone,
  type ChartSeries,
} from "@/components/charts"

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`)

const requestSeries: ChartSeries<"requests" | "previous">[] = [
  { key: "requests", label: "This period", color: "chart-1" },
  { key: "previous", label: "Previous period", color: "chart-4" },
]
const buildSeries: ChartSeries<"succeeded" | "failed">[] = [
  { key: "succeeded", label: "Succeeded", color: "chart-2" },
  { key: "failed", label: "Failed", color: "destructive" },
]

const computeSeries: ChartSeries<"cpuPct">[] = [
  { key: "cpuPct", label: "CPU %", color: "chart-1" },
]

function formatLimitValue(limit: Pick<UsageLimit, "id" | "unit">, value: number) {
  if (limit.id === "build_artifact_storage" || limit.id === "object_storage") return formatStorageBytes(value)
  if (limit.unit === "bytes") return formatBytes(value)
  if (limit.unit === "minutes") return `${formatNumber(value)} min`
  return formatNumber(value)
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

function daysUntil(isoDate: string) {
  const end = new Date(isoDate).getTime()
  if (!Number.isFinite(end)) return null
  return Math.max(0, Math.ceil((end - Date.now()) / 86_400_000))
}

/** One plan limit: used vs limit, a status line, and the meter. */
function LimitStat({ limit }: { limit: UsageLimit }) {
  const ratio = limit.limit > 0 ? limit.used / limit.limit : 0
  const tone = limitTone(ratio)
  const [value, ...unitParts] = formatLimitValue(limit, limit.used).split(" ")
  return (
    <Stat
      label={limit.label}
      value={value}
      unit={`${unitParts.join(" ")} of ${formatLimitValue(limit, limit.limit)}`.trim()}
      hint={
        <span className={cn(tone.label !== "ok" && tone.text)}>
          {tone.label === "reached" ? "Limit reached" : tone.label === "near" ? `${formatPercent(ratio, 0)} used — nearly at the limit` : `${formatPercent(ratio, 0)} used`}
        </span>
      }
    >
      <UsageMeter used={limit.used} limit={limit.limit} label={`${limit.label} used`} />
    </Stat>
  )
}

function LimitsSkeleton() {
  return (
    <StatGroup>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="grid gap-2.5">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-2 h-1.5 w-full rounded-full" />
        </div>
      ))}
    </StatGroup>
  )
}

/** Headline number at the top of a chart card. */
function Headline({ value, caption, delta, className }: { value: React.ReactNode; caption?: React.ReactNode; delta?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-x-4 gap-y-2", className)}>
      <div className="grid gap-0.5">
        <p className="text-2xl font-medium tracking-tight tabular-nums sm:text-3xl">{value}</p>
        {caption && <p className="text-xs text-muted-foreground">{caption}</p>}
      </div>
      {delta}
    </div>
  )
}

function peakOf(traffic: Usage["trafficByHour"]) {
  let best = { row: 0, column: 0, value: -1 }
  traffic.forEach((row, r) => row.forEach((value, c) => value > best.value && (best = { row: r, column: c, value })))
  return best
}

/**
 * Usage & limits: the plan's limits up top, then the activity behind them — requests, builds,
 * bandwidth, traffic by hour and storage. Limits only; nothing here is a price (brief §6).
 */
export function UsageOverview() {
  const { data, isPending, error, refetch } = useUsage()
  const { data: infrastructure, isPending: infrastructurePending, error: infrastructureError } = useInfrastructureUsage()

  if (error && !data) return <ErrorState title="Usage didn't load." onRetry={() => refetch()} />

  const loading = isPending
  const limit = (id: UsageLimit["id"]) => data?.limits.find((l) => l.id === id)

  const totalRequests = data ? sum(data.requests.map((d) => d.requests)) : 0
  const previousRequests = data ? sum(data.requests.map((d) => d.previous)) : 0
  const totalBuilds = data ? sum(data.builds.map((d) => d.succeeded + d.failed)) : 0
  const failedBuilds = data ? sum(data.builds.map((d) => d.failed)) : 0
  const buildMinutes = limit("build_minutes")
  const bandwidth = limit("bandwidth")
  const peak = data ? peakOf(data.trafficByHour) : null
  const hourlyAverage = data ? sum(data.trafficByHour.flat()) / (7 * 24) : 0
  const resetsIn = data ? daysUntil(data.period.end) : null

  return (
    <div className="grid gap-4">
      {infrastructureError && (
        <p role="status" className="rounded-lg border border-border/60 px-3 py-2 text-sm text-muted-foreground">Compute usage is temporarily unavailable. Workspace plan usage is shown below.</p>
      )}

      {loading || !data ? (
        <LimitsSkeleton />
      ) : (
        <StatGroup>
          {data.limits.map((l) => (
            <LimitStat key={l.id} limit={l} />
          ))}
        </StatGroup>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <ChartCard title="Requests" icon="activity" action={<span>Last 30 days</span>} loading={loading} skeletonHeight={260} className="lg:col-span-2">
          {data && (
            <>
              <Headline
                value={formatNumber(totalRequests)}
                caption={totalRequests === 0 ? "No requests recorded this period" : "Requests served across all projects"}
                delta={
                  previousRequests > 0 ? (
                    <Delta value={(totalRequests - previousRequests) / previousRequests} suffix="vs previous 30 days" />
                  ) : (
                    <span className="text-xs text-muted-foreground">No previous data</span>
                  )
                }
              />
              <ChartLegend series={requestSeries} />
              <AreaTimeSeries data={data.requests} series={requestSeries} format={formatCompact} height={260} />
            </>
          )}
        </ChartCard>

        <ChartCard title="Build minutes" icon="hammer" action={resetsIn != null && <span>Resets in {resetsIn}d</span>} loading={loading} skeletonHeight={300}>
          {buildMinutes && (
            <div className="grid flex-1 content-center gap-4 py-2">
              <TickGauge
                value={buildMinutes.used / buildMinutes.limit}
                color={limitTone(buildMinutes.used / buildMinutes.limit).label === "ok" ? "chart-1" : "brand"}
                label="Build minutes used"
                size={232}
              >
                <span className="text-xs text-muted-foreground">Used this period</span>
                <span className="text-3xl font-medium tracking-tight tabular-nums">{formatNumber(buildMinutes.used)}</span>
                <span className="text-xs text-muted-foreground tabular-nums">of {formatNumber(buildMinutes.limit)} minutes</span>
              </TickGauge>
              <p className="text-center text-xs text-muted-foreground">
                {formatNumber(Math.max(0, buildMinutes.limit - buildMinutes.used))} minutes left
              </p>
            </div>
          )}
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Builds" icon="rocket" action={<span>Last 30 days</span>} loading={loading} skeletonHeight={220}>
          {data && (
            <>
              <Headline
                value={formatNumber(totalBuilds)}
                caption={`${formatPercent((totalBuilds - failedBuilds) / Math.max(1, totalBuilds), 0)} succeeded`}
                delta={<ChartLegend series={buildSeries} />}
              />
              <BarTimeSeries data={data.builds} series={buildSeries} stacked height={220} format={(v) => String(Math.round(v))} />
            </>
          )}
        </ChartCard>

        <ChartCard title="Bandwidth" icon="network" action={<span>This period</span>} loading={loading} skeletonHeight={220}>
          {data && bandwidth && (
            <>
              <Headline value={formatBytes(bandwidth.used)} caption={`of ${formatBytes(bandwidth.limit)} included`} />
              <TickMeter value={bandwidth.used / bandwidth.limit} color={limitTone(bandwidth.used / bandwidth.limit).label === "ok" ? "chart-1" : "brand"} label="Bandwidth used" className="mt-5" />
              <p className="mt-3 text-xs text-muted-foreground">
                {data.bandwidthSource === "workspace-egress"
                  ? "Network egress from workspace instances, including traffic served through the edge."
                  : data.bandwidthSource === "partial-workspace-egress"
                    ? "Measured network egress. Some workspace instances or time windows have missing samples."
                    : "Workspace egress is unavailable. This total covers recorded runtime proxy responses."}
              </p>
              {data.bandwidthByProject.length > 0 && (
                <div className="mt-3">
                  <p className="text-xs text-muted-foreground">Runtime proxy responses by project</p>
                  <DotProgressList
                    className="mt-2"
                    items={data.bandwidthByProject.map((p) => ({ key: p.projectId, label: p.name, value: p.bytes }))}
                    format={(v) => formatBytes(v)}
                  />
                </div>
              )}
            </>
          )}
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <ChartCard title="Traffic by hour" icon="clock" action={<span>Last 7 days · UTC</span>} loading={loading} skeletonHeight={200} className="lg:col-span-2">
          {data && (peak && peak.value > 0 ? (
            <>
              <Headline
                value={formatCompact(peak.value)}
                caption={`Peak · ${WEEKDAYS[peak.row]} ${HOURS[peak.column]}–${HOURS[(peak.column + 1) % 24]}`}
                delta={
                  <div className="grid text-right">
                    <span className="text-lg font-medium tabular-nums">{formatCompact(Math.round(hourlyAverage))}</span>
                    <span className="text-xs text-muted-foreground">Avg / hour</span>
                  </div>
                }
              />
              <Heatmap
                rows={WEEKDAYS}
                columns={HOURS}
                values={data.trafficByHour}
                format={(v) => `${formatNumber(v)} requests`}
                columnTicks={{ 0: "12a", 6: "6a", 12: "12p", 18: "6p", 23: "11p" }}
              />
            </>
          ) : (
            <p className="py-2 text-sm text-muted-foreground">No requests recorded yet. Traffic appears here once your live deployments start serving.</p>
          ))}
        </ChartCard>

        <div className="grid gap-4">
          <ChartCard title="Storage" icon="database" loading={loading} skeletonHeight={90}>
            {data && <StorageLimitMeters limits={data.limits} />}
          </ChartCard>
          <ChartCard title="Responses without a server error" icon="heart-pulse" action={<span>This period</span>} loading={loading} skeletonHeight={60}>
            {data &&
              ((data.periodRequests ?? totalRequests) === 0 ? (
                <p className="py-2 text-sm text-muted-foreground">No traffic recorded in this billing period.</p>
              ) : (
                <>
                  <Headline value={formatPercent(data.uptime, 2)} caption="Recorded HTTP responses this period" />
                  <TickMeter value={data.uptime} color="success" showLabel={false} height={28} label="Responses without a server error" />
                </>
              ))}
          </ChartCard>
        </div>
      </div>

      <ChartCard title="Compute usage" icon="cpu" action={<span>Last 24h</span>} loading={loading} skeletonHeight={260}>
        {data && data.compute.available ? (
          <>
            <Headline
              value={formatPercent((data.compute.latest?.cpuPct ?? 0) / 100, 0)}
              caption={`CPU ${formatPercent((data.compute.latest?.cpuPct ?? 0) / 100, 0)} · RAM ${formatBytes((data.compute.latest?.ramMb ?? 0) * 1024 * 1024)} · ${data.compute.points.length} hourly samples`}
              delta={
                data.compute.points.length > 1 ? (
                  <Delta
                    value={(data.compute.latest!.cpuPct - data.compute.points[0].cpuPct) / 100}
                    inverse
                    suffix="vs first sample"
                  />
                ) : null
              }
            />
            <ChartLegend series={computeSeries} />
            <AreaTimeSeries
              data={data.compute.points.map((point) => ({ date: point.t, cpuPct: point.cpuPct }))}
              series={computeSeries}
              xKey="date"
              height={260}
              format={formatCompact}
              xFormat={(value) => new Date(value).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })}
              tooltipLabelFormat={(value) => new Date(value).toLocaleString("en", { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })}
            />
          </>
        ) : (
          <p className="py-2 text-sm text-muted-foreground">Compute metrics are unavailable until your workspace starts reporting telemetry.</p>
        )}
      </ChartCard>

      <ChartCard title="Managed compute" icon="server" action={<span>Workspace infrastructure</span>} loading={infrastructurePending} skeletonHeight={150}>
        {infrastructureError && !infrastructure && (
          <p className="text-sm text-muted-foreground">Infrastructure telemetry is temporarily unavailable.</p>
        )}
        {infrastructure && (
          <div className="grid gap-4">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <p className="text-2xl font-medium tabular-nums">{formatNumber(infrastructure.totals.instances)}</p>
                <p className="text-xs text-muted-foreground">Instances</p>
              </div>
              <div>
                <p className="text-2xl font-medium tabular-nums">{formatNumber(infrastructure.totals.running)}</p>
                <p className="text-xs text-muted-foreground">Running</p>
              </div>
              <div>
                <p className="text-2xl font-medium tabular-nums">{formatCompact(infrastructure.totals.samples)}</p>
                <p className="text-xs text-muted-foreground">Metric samples</p>
              </div>
            </div>
            {infrastructure.items.length > 0 ? (
              <div className="divide-y divide-border/60">
                {infrastructure.items.slice(0, 5).map((item) => (
                  <div key={item.instanceId} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{item.plan}</p>
                      <p className="text-xs text-muted-foreground">{item.status.replaceAll("_", " ").toLowerCase()}</p>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>CPU {formatPercent(item.usage.averageCpuPct / 100, 0)}</span>
                      <span>RAM {formatBytes(item.usage.peakRamMb * 1024 * 1024)}</span>
                      <span>Disk {item.usage.peakDiskGb.toFixed(2)} GB</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No managed compute instances are assigned to this workspace yet.</p>
            )}
          </div>
        )}
      </ChartCard>
    </div>
  )
}

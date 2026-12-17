"use client"

import * as React from "react"

import { formatCompact, formatNumber, formatPercent } from "@/lib/format"
import { useProject, useProjectMetrics, useCodePadMetrics, type MetricsRange, type ProjectMetrics as Metrics } from "@/features/projects/projects"
import { ProjectGate } from "@/features/projects/components/project-gate"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/components/app-shell/page"
import { ErrorState } from "@/components/app-shell/error-state"
import { CodePadMetricsCharts } from "@/features/codepad/components/codepad-metrics-charts"
import { Segmented } from "@/components/shared/segmented"
import { AreaTimeSeries, ChartCard, ChartLegend, DotProgressList, Stat, TickMeter, type ChartSeries } from "@/components/charts"

const timeOf = (range: MetricsRange) => (v: string) =>
  range === "7d"
    ? new Date(v).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })
    : new Date(v).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
const longTime = (v: string) => new Date(v).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

const trafficSeries: ChartSeries<"requests" | "errors">[] = [
  { key: "requests", label: "Requests", color: "brand" },
  { key: "errors", label: "Errors", color: "destructive" },
]
const latencySeries: ChartSeries<"p95" | "p50">[] = [
  { key: "p95", label: "p95", color: "chart-1" },
  { key: "p50", label: "p50", color: "chart-2" },
]

function Charts({ data, range }: { data: Metrics; range: MetricsRange }) {
  const series = data.series.map((s) => ({ date: s.t, ...s }))
  const xFormat = timeOf(range)
  const computeSeries = series.map(point => point.samples === 0 ? { ...point, cpu: null, memory: null } : point)
  const latencyPoints = series.map(point => point.requests === 0 ? { ...point, p50: null, p95: null } : point)
  const latestCompute = computeSeries.filter(point => point.memory !== null).at(-1)
  const latestMemory = latestCompute?.memory
  const memoryLabel = latestMemory == null ? "—" : data.memoryLimit > 0
    ? `${formatNumber(latestMemory)} / ${formatNumber(data.memoryLimit)} MB`
    : `${formatNumber(latestMemory)} MB`
  const available = data.traffic?.available !== false
  const hasRequests = available && data.summary.requests > 0
  const responses = [
    { code: "2xx", label: "Success", count: data.statuses.ok, color: "bg-success" },
    { code: "3xx", label: "Redirect", count: data.statuses.redirect, color: "bg-chart-3" },
    { code: "4xx", label: "Client error", count: data.statuses.clientError, color: "bg-brand" },
    { code: "5xx", label: "Server error", count: data.statuses.serverError, color: "bg-destructive" },
  ]
  const total = responses.reduce((sum, group) => sum + group.count, 0)

  return (
    <div className="@container grid grid-cols-1 gap-4">
      <section aria-label="Traffic summary" className="overflow-hidden rounded-2xl border border-border/70 bg-card">
        <div className="workspace-grid grid grid-cols-2 @min-[44rem]:grid-cols-4 [&>*]:p-4 @min-[44rem]:[&>*]:p-5">
          <Stat size="lg" label="Requests" value={available ? formatCompact(data.summary.requests) : "—"} hint="Runtime proxy" />
          <Stat size="lg" className="border-l" label="p95 latency" value={hasRequests ? formatNumber(data.summary.p95) : "—"} unit={hasRequests && "ms"} hint="95th percentile" />
          <Stat size="lg" className="border-t @min-[44rem]:border-t-0 @min-[44rem]:border-l" label="Error rate" value={hasRequests ? formatPercent(data.summary.errorRate, 2) : "—"} hint="5xx responses" />
          <Stat size="lg" className="border-t border-l @min-[44rem]:border-t-0" label="Non-5xx rate" value={hasRequests ? formatPercent(data.summary.uptime, 2) : "—"} hint="No server error" />
        </div>
        <div className="surface-band flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-xs text-muted-foreground sm:px-5">
          <span className="inline-flex items-center gap-2">
            <span aria-hidden className="h-1 w-8 bg-[repeating-linear-gradient(90deg,var(--brand)_0_4px,transparent_4px_7px)] motion-safe:animate-[cable-flow_2s_linear_infinite]" />
            Refreshes every 30 seconds
          </span>
          {data.asOf && <time dateTime={data.asOf}>Through {longTime(data.asOf)}</time>}
        </div>
      </section>

      {!hasRequests ? (
        <div className="flex items-center gap-3 rounded-2xl border bg-card p-5 text-sm text-muted-foreground" role="status">
          <Icon name="activity" />
          {available ? "No requests reached the runtime proxy in this period." : "Request data is unavailable for this period."}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 @min-[44rem]:grid-cols-2">
          {series.length ? (
            <>
              <ChartCard title="Traffic" icon="activity" action={<ChartLegend series={trafficSeries} />}>
                <AreaTimeSeries data={series} series={trafficSeries} showPoints={series.length === 1} format={formatCompact} xFormat={xFormat} tooltipLabelFormat={longTime} height={210} />
              </ChartCard>
              <ChartCard title="Latency" icon="clock" action={<ChartLegend series={latencySeries} />}>
                <AreaTimeSeries data={latencyPoints} series={latencySeries} showPoints format={(v) => v >= 1000 ? `${+(v / 1000).toFixed(2)}s` : `${Math.round(v)}ms`} xFormat={xFormat} tooltipLabelFormat={longTime} height={210} />
              </ChartCard>
            </>
          ) : null}
          <ChartCard title="HTTP responses" icon="layers" action={total > 0 && <span className="text-xs">{formatNumber(total)} total</span>}>
            {!total ? <p className="py-4 text-sm text-muted-foreground">No response codes recorded.</p> : (
              <ul className="grid gap-3 pt-2 text-sm">
                {responses.map(({ code, label, count, color }) => (
                  <li key={code} className="flex items-center gap-2 tabular-nums">
                    <span className="surface-raised flex items-center gap-1.5 rounded-md px-2 py-1 text-xs">
                      <span aria-hidden className={`size-1.5 rounded-[1px] ${color}`} />
                      {code}
                    </span>
                    <span className="text-muted-foreground">{label}</span>
                    <span className="ml-auto">{formatNumber(count)}</span>
                    <span className="w-16 text-right text-xs text-muted-foreground">{formatPercent(count / total, 1)}</span>
                  </li>
                ))}
              </ul>
            )}
          </ChartCard>
          <ChartCard title="Busiest paths" icon="network" action={<span className="text-xs">p95 · Requests</span>}>
            {data.paths.length ? (
              <DotProgressList
                items={data.paths.map((p) => ({
                  key: p.path,
                  label: (
                    <span className="flex min-w-0 items-baseline justify-between gap-2">
                      <span className="truncate text-sm" title={p.path}>{p.path}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{p.p95} ms</span>
                    </span>
                  ),
                  value: p.requests,
                }))}
                format={formatCompact}
                color="brand"
                dots={36}
              />
            ) : <p className="py-4 text-sm text-muted-foreground">No path breakdown for this period.</p>}
          </ChartCard>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-medium tracking-tight">Instance resources</h2>
        {data.compute?.available && latestCompute && <span className="text-xs text-muted-foreground">Latest interval · {longTime(latestCompute.t)}</span>}
      </div>
      {data.compute?.available && latestCompute ? (
        <div className="grid grid-cols-1 gap-4 @min-[44rem]:grid-cols-2">
          <ChartCard title="CPU" icon="cpu" action={data.compute.cpuLimit > 0 && <span className="text-xs">{data.compute.cpuLimit} vCPU</span>}>
            <span className="text-xl font-medium tabular-nums">{latestCompute.cpu == null ? "—" : `${formatNumber(latestCompute.cpu)}%`}</span>
            <AreaTimeSeries data={computeSeries} showPoints series={[{ key: "cpu", label: "CPU", color: "chart-2" }]} format={(v) => `${Math.round(v)}%`} xFormat={xFormat} tooltipLabelFormat={longTime} height={155} />
          </ChartCard>
          <ChartCard title="Memory" icon="server" action={<span className="text-xs">{memoryLabel}</span>}>
            {latestMemory != null && data.memoryLimit > 0 && <TickMeter value={latestMemory / data.memoryLimit} height={28} color="brand" showLabel={false} label="Memory used" />}
            <AreaTimeSeries data={computeSeries} showPoints series={[{ key: "memory", label: "Memory", color: "chart-2" }]} format={(v) => v >= 1024 ? `${+(v / 1024).toFixed(1)}GB` : `${Math.round(v)}MB`} xFormat={xFormat} tooltipLabelFormat={longTime} height={155} />
          </ChartCard>
        </div>
      ) : (
        <p className="rounded-2xl border bg-card p-5 text-sm text-muted-foreground">CPU and memory data are unavailable for this period.</p>
      )}
    </div>
  )
}

/** Project › Metrics: traffic, latency and resources of the live deployment, over 1h / 24h / 7d. */
export function ProjectMetrics({ projectId, padId }: { projectId: string; padId?: string }) {
  const query = useProject(projectId)
  const [range, setRange] = React.useState<MetricsRange>("24h")
  const metrics = useProjectMetrics(projectId, range)
  const codePad = useCodePadMetrics(padId ?? "", range)
  return (
    <ProjectGate query={query}>
      {(project) => (
        <div className="grid grid-cols-1 gap-6">
          <PageHeader
            title="Metrics"
            description={project.url ? `Traffic and resources for ${project.url}.` : "Recorded traffic and assigned instance telemetry."}
            actions={
              <div className="flex items-center gap-2">
                <Segmented
                  label="Time range"
                  value={range}
                  onChange={setRange}
                  options={[
                    { value: "1h", label: "1h" },
                    { value: "24h", label: "24h" },
                    { value: "7d", label: "7d" },
                  ]}
                />
                <Button variant="outline" size="icon" aria-label="Refresh metrics" title="Refresh metrics" disabled={metrics.isFetching || codePad.isFetching} onClick={() => {
                  void metrics.refetch()
                  if (padId) void codePad.refetch()
                }}>
                  <Icon name="refresh" size="sm" className={metrics.isFetching ? "motion-safe:animate-spin" : undefined} />
                </Button>
              </div>
            }
          />
          {metrics.isPending ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {Array.from({ length: 4 }, (_, i) => (
                <ChartCard key={i} title="…" loading skeletonHeight={200} />
              ))}
            </div>
          ) : metrics.isError && !metrics.data ? (
            <ErrorState title="Metrics couldn't be loaded." onRetry={() => metrics.refetch()} retrying={metrics.isRefetching} />
          ) : metrics.data ? (
            <>
              {metrics.isRefetchError && <p role="status" className="text-sm text-muted-foreground">Refresh failed. Showing the last loaded metrics.</p>}
              <Charts data={metrics.data} range={metrics.data.range} />
              {padId && (
                <div className="mt-8">
                  <h2 className="text-sm font-semibold text-muted-foreground">CodePad Resource Usage</h2>
                  {codePad.isPending ? (
                    <div className="grid gap-4 lg:grid-cols-2">
                      {Array.from({ length: 2 }, (_, i) => (
                        <ChartCard key={i} title="…" loading skeletonHeight={200} />
                      ))}
                    </div>
                  ) : codePad.error ? (
                    <ErrorState title="CodePad metrics couldn't be loaded." onRetry={() => codePad.refetch()} retrying={codePad.isRefetching} />
                  ) : codePad.data ? (
                    <CodePadMetricsCharts data={codePad.data} />
                  ) : null}
                </div>
              )}
            </>
          ) : null}
        </div>
      )}
    </ProjectGate>
  )
}

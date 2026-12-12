"use client"

import * as React from "react"

import { formatCompact, formatNumber, formatPercent } from "@/lib/format"
import { useProject, useProjectMetrics, useCodePadMetrics, type MetricsRange, type ProjectMetrics as Metrics } from "@/features/projects/projects"
import { ProjectGate } from "@/features/projects/components/project-gate"
import { PageHeader } from "@/components/app-shell/page"
import { EmptyState } from "@/components/app-shell/empty-state"
import { Segmented } from "@/components/shared/segmented"
import { AreaTimeSeries, ChartCard, ChartLegend, DotProgressList, SegmentedMeter, Stat, StatGroup, TickMeter, type ChartSeries } from "@/components/charts"

const timeOf = (range: MetricsRange) => (v: string) =>
  range === "7d"
    ? new Date(v).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })
    : new Date(v).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
const longTime = (v: string) => new Date(v).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

const trafficSeries: ChartSeries<"requests" | "errors">[] = [
  { key: "requests", label: "Requests", color: "chart-1" },
  { key: "errors", label: "Errors", color: "destructive" },
]
const latencySeries: ChartSeries<"p95" | "p50">[] = [
  { key: "p95", label: "p95", color: "chart-1" },
  { key: "p50", label: "p50", color: "chart-4" },
]

function Charts({ data, range }: { data: Metrics; range: MetricsRange }) {
  const series = data.series.map((s) => ({ date: s.t, ...s }))
  const xFormat = timeOf(range)
  const computeSeries = series.filter(point => point.samples === undefined || point.samples > 0)
  const latestMemory = computeSeries.at(-1)?.memory ?? 0
  const total = Object.values(data.statuses).reduce((a, b) => a + b, 0)
  return (
    <div className="grid gap-4">
      {(!data.compute || !data.compute.available) && (
        <p role="status" className="rounded-lg border border-border/60 px-3 py-2 text-sm text-muted-foreground">CPU and memory charts are waiting for real telemetry from the assigned compute instance. Traffic and latency metrics remain available.</p>
      )}
      <StatGroup>
        <Stat label="Requests" value={formatCompact(data.summary.requests)} hint={`in the last ${range}`} />
        <Stat label="Error rate" value={data.summary.requests ? formatPercent(data.summary.errorRate, 2) : "—"} hint="5xx responses" />
        <Stat label="p95 latency" value={data.summary.requests ? String(data.summary.p95) : "—"} unit="ms" hint="95% of requests faster" />
        <Stat label="Responses without a server error" value={data.summary.requests ? formatPercent(data.summary.uptime, 2) : "—"} hint="Recorded HTTP responses" />
      </StatGroup>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Requests" icon="activity" action={<ChartLegend series={trafficSeries} />}>
          <AreaTimeSeries data={series} series={trafficSeries} format={formatCompact} xFormat={xFormat} tooltipLabelFormat={longTime} height={210} />
        </ChartCard>
        <ChartCard title="Latency" icon="clock" action={<ChartLegend series={latencySeries} />}>
          <AreaTimeSeries data={series} series={latencySeries} format={(v) => `${Math.round(v)}ms`} xFormat={xFormat} tooltipLabelFormat={longTime} height={210} />
        </ChartCard>
        {data.compute?.available && (
          <>
            <ChartCard title="Instance CPU" icon="cpu" action={<span className="font-mono text-xs">{data.compute.cpuLimit > 0 ? `${data.compute.cpuLimit} vCPU` : "Compute"}</span>}>
              <AreaTimeSeries data={computeSeries} series={[{ key: "cpu", label: "CPU", color: "chart-2" }]} format={(v) => `${Math.round(v)}%`} xFormat={xFormat} tooltipLabelFormat={longTime} height={180} />
            </ChartCard>
            <ChartCard title="Instance memory" icon="server" action={<span className="font-mono text-xs">{formatNumber(latestMemory)} / {data.memoryLimit} MB</span>}>
              <TickMeter value={latestMemory / Math.max(1, data.memoryLimit)} label="Memory used" className="mt-4" />
              <AreaTimeSeries data={computeSeries} series={[{ key: "memory", label: "Memory", color: "chart-2" }]} format={(v) => `${Math.round(v)} MB`} xFormat={xFormat} tooltipLabelFormat={longTime} height={150} />
            </ChartCard>
          </>
        )}
        <ChartCard title="Responses" icon="layers" action={<span className="font-mono text-xs">{formatCompact(total)} total</span>}>
          <SegmentedMeter
            segments={[
              { key: "ok", label: "2xx", value: data.statuses.ok, color: "success" },
              { key: "redirect", label: "3xx", value: data.statuses.redirect, color: "chart-3" },
              { key: "client", label: "4xx", value: data.statuses.clientError, color: "brand" },
              { key: "server", label: "5xx", value: data.statuses.serverError, color: "destructive" },
            ]}
            format={formatCompact}
          />
        </ChartCard>
        <ChartCard title="Busiest paths" icon="network" action={<span className="font-mono text-xs">p95</span>}>
          <DotProgressList
            items={data.paths.map((p) => ({
              key: p.path,
              label: (
                <span className="flex min-w-0 items-baseline justify-between gap-3">
                  <span className="truncate font-mono text-[0.8rem]">{p.path}</span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">{p.p95}ms</span>
                </span>
              ),
              value: p.requests,
            }))}
            format={formatCompact}
            dots={32}
          />
        </ChartCard>
      </div>
    </div>
  )
}

const codepadCpuSeries: ChartSeries<"cpu">[] = [{ key: "cpu", label: "CPU", color: "chart-5" }]
const codepadMemorySeries: ChartSeries<"memory">[] = [{ key: "memory", label: "Memory", color: "chart-4" }]

function CodePadCharts({ data, range }: { data: { range: string; summary: { avgCpu: number; peakCpu: number; avgMemory: number; peakMemory: number; sampleCount: number }; series: Array<{ t: string; cpu: number; memory: number }> }; range: MetricsRange }) {
  const series = data.series.map((s) => ({ date: s.t, ...s }))
  const xFormat = timeOf(range)
  const latestCpu = data.series.at(-1)?.cpu ?? 0
  const latestMemory = series.at(-1)?.memory ?? 0
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {data.summary.sampleCount === 0 ? (
        <EmptyState icon="cpu" title="No CodePad resource samples yet." description="Run the pad to collect CPU and memory metrics." />
      ) : (
        <>
          <StatGroup>
            <Stat label="Avg CPU" value={data.summary.avgCpu} unit="%" hint={`peak: ${data.summary.peakCpu}%`} />
            <Stat label="Peak CPU" value={data.summary.peakCpu} unit="%" hint="maximum observed" />
            <Stat label="Avg Memory" value={formatNumber(data.summary.avgMemory)} unit="MB" hint={`peak: ${data.summary.peakMemory} MB`} />
            <Stat label="Peak Memory" value={formatNumber(data.summary.peakMemory)} unit="MB" hint="maximum observed" />
            <Stat label="Samples" value={data.summary.sampleCount} hint="resource readings" />
          </StatGroup>
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="CodePad CPU" icon="cpu" action={<span className="font-mono text-xs">{latestCpu}%</span>}>
              <AreaTimeSeries data={series} series={codepadCpuSeries} format={(v) => `${Math.round(v)}%`} xFormat={xFormat} tooltipLabelFormat={longTime} height={180} />
            </ChartCard>
            <ChartCard title="CodePad Memory" icon="cpu" action={<span className="font-mono text-xs">{formatNumber(latestMemory)} MB</span>}>
              <TickMeter value={latestMemory / 512} label="Memory used" className="mt-4" />
              <AreaTimeSeries data={series} series={codepadMemorySeries} format={(v) => `${Math.round(v)} MB`} xFormat={xFormat} tooltipLabelFormat={longTime} height={150} />
            </ChartCard>
          </div>
        </>
      )}
    </div>
  )
}

/** Project › Metrics: traffic, latency and resources of the live deployment, over 1h / 24h / 7d. */
export function ProjectMetrics({ projectId, padId }: { projectId: string; padId?: string }) {
  const query = useProject(projectId)
  const [range, setRange] = React.useState<MetricsRange>("24h")
  const metrics = useProjectMetrics(projectId, range)
  const codePad = padId ? useCodePadMetrics(padId, range) : undefined
  return (
    <ProjectGate query={query}>
      {(project) => (
        <div className="grid gap-4">
          <PageHeader
            title="Metrics"
            description={project.url ? `Traffic and resources for ${project.url}.` : "Metrics start once the project is live."}
            actions={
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
            }
          />
          {!project.url && metrics.data?.summary.requests === 0 ? (
            <EmptyState icon="analytics" title="Nothing to measure yet." description="Requests, latency and resources appear here once the project is serving traffic." />
          ) : metrics.isPending ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {Array.from({ length: 4 }, (_, i) => (
                <ChartCard key={i} title="…" loading skeletonHeight={200} />
              ))}
            </div>
          ) : metrics.error ? (
            <EmptyState icon="analytics" title="Metrics couldn't be loaded." description="The metrics API returned an error. Check the deployment telemetry connection and retry." />
          ) : metrics.data ? (
            <>
              <div className={metrics.isPlaceholderData ? "opacity-60 transition-opacity" : "transition-opacity"}>
                <Charts data={metrics.data} range={range} />
              </div>
              {padId && codePad && (
                <div className="mt-8">
                  <h2 className="text-sm font-semibold text-muted-foreground">CodePad Resource Usage</h2>
                  {codePad.isPending ? (
                    <div className="grid gap-4 lg:grid-cols-2">
                      {Array.from({ length: 2 }, (_, i) => (
                        <ChartCard key={i} title="…" loading skeletonHeight={200} />
                      ))}
                    </div>
                  ) : codePad.error ? (
                    <EmptyState icon="cpu" title="CodePad metrics couldn't be loaded." description="Run the pad to collect CPU and memory metrics." />
                  ) : codePad.data ? (
                    <CodePadCharts data={codePad.data} range={range} />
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

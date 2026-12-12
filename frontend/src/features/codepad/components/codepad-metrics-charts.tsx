"use client"

import { AreaTimeSeries, ChartCard, Stat, StatGroup } from "@/components/charts"
import { EmptyState } from "@/components/app-shell/empty-state"
import type { CodePadMetrics } from "@/features/projects/projects"
import { formatNumber } from "@/lib/format"

const cpuSeries = [{ key: "cpu", label: "CPU", color: "chart-5" }] as const
const memorySeries = [{ key: "memory", label: "Memory", color: "chart-4" }] as const
const formatTimestamp = (value: string) => new Date(value).toLocaleString("en-GB", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
})

export function CodePadMetricsCharts({ data }: { data: CodePadMetrics }) {
  if (data.summary.sampleCount === 0) {
    return <EmptyState icon="cpu" title="No CodePad measurements in this period." description="Run a Node.js or Python pad to collect CPU and memory measurements." />
  }

  const series = data.series.map((point) => ({
    date: point.t,
    cpu: point.samples === 0 ? null : point.cpu,
    memory: point.samples === 0 ? null : point.memory,
  }))
  const formatBucket = (value: string) => data.range === "7d"
    ? new Date(value).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })
    : new Date(value).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })

  return (
    <div className="grid gap-4">
      {data.latest && <p className="text-sm text-muted-foreground">Last sampled {formatTimestamp(data.latest.t)}</p>}
      <StatGroup>
        <Stat label="Average CPU" value={formatNumber(data.summary.avgCpu)} unit="%" hint="100% equals one CPU core" />
        <Stat label="Peak CPU" value={formatNumber(data.summary.peakCpu)} unit="%" hint="Maximum observed" />
        <Stat label="Average memory" value={formatNumber(data.summary.avgMemory)} unit="MiB" />
        <Stat label="Peak memory" value={formatNumber(data.summary.peakMemory)} unit="MiB" hint="Maximum observed" />
        <Stat label="Samples" value={formatNumber(data.summary.sampleCount)} />
      </StatGroup>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="CodePad CPU" icon="cpu" action={data.latest && <span className="font-mono text-xs">{formatNumber(data.latest.cpu)}%</span>}>
          <AreaTimeSeries data={series} series={cpuSeries} showPoints format={(value) => `${formatNumber(value)}%`} xFormat={formatBucket} tooltipLabelFormat={formatTimestamp} height={180} />
        </ChartCard>
        <ChartCard title="CodePad memory" icon="server" action={data.latest && <span className="font-mono text-xs">{formatNumber(data.latest.memory)} MiB</span>}>
          <AreaTimeSeries data={series} series={memorySeries} showPoints format={(value) => `${formatNumber(value)} MiB`} xFormat={formatBucket} tooltipLabelFormat={formatTimestamp} height={180} />
        </ChartCard>
      </div>
    </div>
  )
}

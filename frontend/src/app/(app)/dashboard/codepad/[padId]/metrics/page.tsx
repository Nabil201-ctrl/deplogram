"use client"

import * as React from "react"

import { Page } from "@/components/app-shell/page"
import { PageHeader } from "@/components/app-shell/page"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"
import { Segmented } from "@/components/shared/segmented"
import { AreaTimeSeries, ChartCard, Stat, StatGroup, TickMeter } from "@/components/charts"
import { formatNumber } from "@/lib/format"
import { useCodePadMetrics, type MetricsRange } from "@/features/projects/projects"
import { usePad } from "@/features/codepad/codepad"

const timeOf = (range: MetricsRange) => (v: string) =>
  range === "7d"
    ? new Date(v).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })
    : new Date(v).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
const longTime = (v: string) => new Date(v).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

const codepadCpuSeries = [{ key: "cpu", label: "CPU", color: "chart-5" }] as const
const codepadMemorySeries = [{ key: "memory", label: "Memory", color: "chart-4" }] as const

function CodePadCharts({
  data,
  range,
}: {
  data: {
    range: string
    summary: { avgCpu: number; peakCpu: number; avgMemory: number; peakMemory: number; sampleCount: number }
    series: Array<{ t: string; cpu: number; memory: number }>
  }
  range: MetricsRange
}) {
  const series = data.series.map((s) => ({ date: s.t, ...s }))
  const xFormat = timeOf(range)
  const latestCpu = data.series.at(-1)?.cpu ?? 0
  const latestMemory = data.series.at(-1)?.memory ?? 0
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

/** CodePad › Metrics: CPU and memory resource usage over time. */
export default function CodePadMetricsPage({ params }: { params: Promise<{ padId: string }> }) {
  const { padId } = React.use(params)
  const [range, setRange] = React.useState<MetricsRange>("24h")
  const { data: pad, isPending, isError, error, refetch, isRefetching } = usePad(padId)
  const codePad = useCodePadMetrics(padId, range)

  if (isPending) return <Page width="wide"><div className="flex h-full items-center justify-center">Loading pad…</div></Page>
  if (isError) {
    if ((error as any)?.status === 404) {
      return (
        <Page width="wide">
          <ErrorState title="That pad doesn't exist." description="It may have been deleted, or the link is wrong." onRetry={() => refetch()} retrying={isRefetching} />
        </Page>
      )
    }
    return (
      <Page width="wide">
        <ErrorState title="This pad didn't load." onRetry={() => refetch()} retrying={isRefetching} />
      </Page>
    )
  }

  return (
    <Page width="wide">
      <PageHeader
        title="Metrics"
        description={`CPU and memory usage for pad "${pad?.name}".`}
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
    </Page>
  )
}

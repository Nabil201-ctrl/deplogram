"use client"

import * as React from "react"

import { Page } from "@/components/app-shell/page"
import { PageHeader } from "@/components/app-shell/page"
import { ErrorState } from "@/components/app-shell/error-state"
import { Segmented } from "@/components/shared/segmented"
import { ChartCard } from "@/components/charts"
import { CodePadMetricsCharts } from "@/features/codepad/components/codepad-metrics-charts"
import { useCodePadMetrics, type MetricsRange } from "@/features/projects/projects"
import { usePad } from "@/features/codepad/codepad"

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
        <ErrorState title="CodePad metrics couldn't be loaded." onRetry={() => codePad.refetch()} retrying={codePad.isRefetching} />
      ) : codePad.data ? (
        <CodePadMetricsCharts data={codePad.data} />
      ) : null}
    </Page>
  )
}

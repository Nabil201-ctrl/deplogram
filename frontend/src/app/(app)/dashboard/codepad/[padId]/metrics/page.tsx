"use client"

import * as React from "react"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { ErrorState } from "@/components/app-shell/error-state"
import { Segmented } from "@/components/shared/segmented"
import { Icon } from "@/components/shared/icon"
import { buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ChartCard } from "@/components/charts"
import { CodePadMetricsCharts } from "@/features/codepad/components/codepad-metrics-charts"
import { useCodePadMetrics, type MetricsRange } from "@/features/projects/projects"
import { usePad } from "@/features/codepad/codepad"
import { ApiError } from "@/lib/api-client"

/** CodePad › Metrics: CPU and memory resource usage over time. */
export default function CodePadMetricsPage({ params }: { params: Promise<{ padId: string }> }) {
  const { padId } = React.use(params)
  const [range, setRange] = React.useState<MetricsRange>("24h")
  const { data: pad, isPending, isError, error, refetch, isRefetching } = usePad(padId)
  const codePad = useCodePadMetrics(padId, range)

  if (isPending) {
    return (
      <Page width="wide">
        <div className="grid gap-4">
          <div className="flex items-center justify-between gap-4">
            <div className="grid gap-2">
              <Skeleton className="h-7 w-36 rounded-lg" />
              <Skeleton className="h-4 w-64 rounded-lg" />
            </div>
            <Skeleton className="h-9 w-48 rounded-full" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-64 rounded-2xl" />
            <Skeleton className="h-64 rounded-2xl" />
          </div>
        </div>
      </Page>
    )
  }

  if (isError) {
    if (error instanceof ApiError && error.status === 404) {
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
        description={`CPU and memory usage for pad “${pad?.name}”.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/dashboard/codepad/${padId}`} className={buttonVariants({ variant: "outline" })}>
              <Icon name="arrow-left" /> Back to editor
            </Link>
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
          </div>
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

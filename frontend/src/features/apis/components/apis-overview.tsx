"use client"

import * as React from "react"
import Link from "next/link"

import { formatCompact, formatNumber } from "@/lib/format"
import { API_BASE_URL, useApiUsage } from "@/features/apis/apis"
import { ApiUsageStrip, RecentRequests } from "./api-parts"
import { BarTimeSeries, ChartCard, type ChartSeries } from "@/components/charts"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { PageSection } from "@/components/app-shell/page"

const series: ChartSeries<"requests">[] = [
  { key: "requests", label: "Requests", color: "brand" },
]

export function ApisOverview() {
  const { data, isPending, error, refetch } = useApiUsage()
  const [range, setRange] = React.useState<"7" | "30">("30")
  const email = data?.apis.find((entry) => entry.id === "email")
  const daily = email?.daily.slice(-Number(range)) ?? []
  const requests = daily.reduce((sum, day) => sum + day.requests, 0)
  const errors = daily.reduce((sum, day) => sum + day.errors, 0)

  return (
    <>
      <ApiUsageStrip api="email" />
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <ChartCard
          title="Email requests"
          icon="analytics"
          action={
            <Segmented
              label="Request history"
              size="sm"
              value={range}
              onChange={setRange}
              options={[{ value: "7", label: "7d" }, { value: "30", label: "30d" }]}
            />
          }
          loading={isPending}
          error={error}
          onRetry={() => refetch()}
          skeletonHeight={260}
        >
          {daily.length ? (
            <>
              <div className="flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground">
                <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">{formatNumber(requests)}</span>
                requests · {formatNumber(errors)} {errors === 1 ? "error" : "errors"}
              </div>
              <BarTimeSeries data={daily} series={series} height={210} format={formatCompact} />
            </>
          ) : (
            <div className="workspace-grid grid min-h-56 place-items-center text-sm text-muted-foreground">No request history for this period.</div>
          )}
        </ChartCard>

        <section className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border/75 bg-card shadow-sm">
          <div className="workspace-grid surface-band flex items-center gap-3 border-b border-border/70 p-5">
            <span className="surface-raised grid size-10 place-items-center rounded-xl text-brand-ink">
              <Icon name="plug" />
            </span>
            <h2 className="font-medium">Connect your app</h2>
            <span aria-hidden className="ml-auto h-1 w-14 bg-[repeating-linear-gradient(90deg,var(--brand)_0_4px,transparent_4px_7px)] opacity-60 motion-safe:animate-[cable-flow_3s_linear_infinite]" />
          </div>
          <div className="grid gap-2 p-5">
            <span className="text-xs font-medium text-muted-foreground">Base URL</span>
            <div className="surface-sunken flex items-center justify-between gap-2 rounded-xl py-1.5 pr-1 pl-3 text-xs">
              <span className="min-w-0 truncate">{API_BASE_URL}</span>
              <CopyButton value={API_BASE_URL} />
            </div>
            <p className="text-sm leading-relaxed text-muted-foreground">Store your key as <code className="text-foreground">DEPLOGRAM_KEY</code> on your server and use it as a Bearer token.</p>
          </div>
          <div className="mt-auto divide-y divide-border/60 border-t border-border/60">
            {([
              { href: "/dashboard/apis/keys?new=1", icon: "key-round", label: "Create an API key" },
              { href: "/dashboard/apis/email", icon: "code", label: "Build an email request" },
            ] as const).map(({ href, icon, label }) => (
              <Link key={href} href={href} className="flex items-center gap-3 px-5 py-3.5 text-sm font-medium transition-colors hover:bg-muted/50">
                <Icon name={icon} size="xs" className="text-muted-foreground" /> {label}
                <Icon name="arrow-right" size="xs" className="ml-auto text-muted-foreground" />
              </Link>
            ))}
          </div>
        </section>
      </div>
      <PageSection title="Recent requests" description="The latest calls across all Email API keys.">
        <RecentRequests api="email" limit={10} />
      </PageSection>
    </>
  )
}

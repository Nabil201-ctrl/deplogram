import type { Metadata } from "next"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { UsageOverview } from "@/features/usage/components/usage-overview"
import { LimitCallout } from "@/features/usage/components/limit-callout"

export const metadata: Metadata = {
  title: "Usage & limits",
}

const usageDestinations = [
  {
    href: "/dashboard/projects",
    title: "Projects",
    description: "Open a project to inspect its deployments, runtime logs and metrics.",
  },
  {
    href: "/dashboard/deployments",
    title: "Deployments",
    description: "Review build outcomes and deployment history across your workspace.",
  },
  {
    href: "/dashboard/storage",
    title: "Storage",
    description: "Manage the files and objects contributing to workspace storage.",
  },
  {
    href: "/dashboard/apis",
    title: "API usage",
    description: "Inspect API products, credentials and request activity.",
  },
  {
    href: "/dashboard/infrastructure/instances",
    title: "Managed instances",
    description: "Create, inspect, start, stop, restart and delete workspace compute.",
  },
  {
    href: "/dashboard/infrastructure/resources",
    title: "Compute resources",
    description: "View instances, clusters and nodes assigned to your workspace.",
  },
]

export default function UsagePage() {
  return (
    <Page width="wide">
      <PageHeader title="Usage & limits" description="What your workspace has used this period, against your plan's limits." />
      <LimitCallout showUsageLink={false} />
      <UsageOverview />

      <section aria-labelledby="usage-destinations-title" className="grid gap-3 border-t border-border/60 pt-6">
        <div className="grid gap-1">
          <h2 id="usage-destinations-title" className="text-base font-medium">Explore workspace resources</h2>
          <p className="text-sm text-muted-foreground">Go directly to the areas behind these usage totals. Each page uses your current Deplogram workspace.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {usageDestinations.map((destination) => (
            <Link
              key={destination.href}
              href={destination.href}
              className="group rounded-xl border border-border/60 p-4 transition-colors hover:border-border hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="text-sm font-medium group-hover:underline group-hover:underline-offset-4">{destination.title}</span>
              <p className="mt-1 text-sm text-muted-foreground">{destination.description}</p>
            </Link>
          ))}
        </div>
      </section>
    </Page>
  )
}

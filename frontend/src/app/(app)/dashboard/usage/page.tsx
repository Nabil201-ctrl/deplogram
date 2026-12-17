import type { Metadata } from "next"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Icon, type IconName } from "@/components/shared/icon"
import { UsageOverview } from "@/features/usage/components/usage-overview"
import { LimitCallout } from "@/features/usage/components/limit-callout"

export const metadata: Metadata = {
  title: "Usage & limits",
}

const usageDestinations: { href: string; title: string; icon: IconName }[] = [
  { href: "/dashboard/projects", title: "Projects", icon: "folder" },
  { href: "/dashboard/deployments", title: "Deployments", icon: "git-branch" },
  { href: "/dashboard/storage", title: "Storage", icon: "database" },
  { href: "/dashboard/apis", title: "Email API", icon: "mail" },
  { href: "/dashboard/instances", title: "Instances", icon: "server" },
]

export default function UsagePage() {
  return (
    <Page width="wide">
      <PageHeader title="Usage & limits" description="Track traffic, builds, storage, and compute against your workspace limits." />
      <LimitCallout showUsageLink={false} />
      <UsageOverview />

      <section aria-labelledby="usage-destinations-title" className="grid gap-3 border-t border-border/60 pt-6">
        <h2 id="usage-destinations-title" className="text-base font-medium tracking-tight">Manage resources</h2>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
          {usageDestinations.map((destination) => (
            <Link
              key={destination.href}
              href={destination.href}
              className="group flex items-center gap-3 rounded-xl border border-border/70 bg-card px-4 py-3 text-sm font-medium transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon name={destination.icon} size="xs" className="text-muted-foreground group-hover:text-brand-ink" />
              {destination.title}
              <Icon name="arrow-right" size="xs" className="ml-auto text-muted-foreground group-hover:text-brand-ink" />
            </Link>
          ))}
        </div>
      </section>
    </Page>
  )
}

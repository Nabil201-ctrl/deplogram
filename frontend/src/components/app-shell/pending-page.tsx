"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { buttonVariants } from "@/components/ui/button"

import { useAppNavigation } from "@/lib/navigation/use-navigation"
import { EmptyState } from "@/components/app-shell/empty-state"
import { Page, PageHeader } from "@/components/app-shell/page"

/** Placeholder for a route that exists in the navigation but has no page yet. */
export function PendingPage() {
  const { trail } = useAppNavigation()
  const current = usePathname() === "/dashboard/team" ? trail.at(-1) : undefined

  return (
    <Page>
      <PageHeader title={current?.label ?? "Not found"} />
      <EmptyState
        icon={current?.icon ?? "layers"}
        title={current ? "Team management is coming soon" : "We couldn’t find this page"}
        description="Return to your workspace to access your projects and deployments."
        actions={<Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>Back to workspace</Link>}
      />
    </Page>
  )
}

import type { Metadata } from "next"
import Link from "next/link"
import { Icon } from "@/components/shared/icon"
import { buttonVariants } from "@/components/ui/button"
import { Suspense } from "react"

import { Page, PageHeader } from "@/components/app-shell/page"
import { DeploymentsTable } from "@/features/deployments/components/deployments-table"
import { LimitCallout } from "@/features/usage/components/limit-callout"

export const metadata: Metadata = {
  title: "Deployments",
}

export default function DeploymentsPage() {
  return (
    <Page width="wide">
      <PageHeader
        title="Deployments"
        description="Follow active builds and review past releases across your projects."
        actions={
          <Link href="/dashboard/new" className={buttonVariants({ size: "sm" })}>
            <Icon name="plus" size="xs" />
            New deployment
          </Link>
        }
      />
      <LimitCallout />
      {/* The table reads its filters from the URL (useSearchParams). */}
      <Suspense>
        <DeploymentsTable />
      </Suspense>
    </Page>
  )
}

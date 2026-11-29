import type { Metadata } from "next"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { ManagedInstancesPanel } from "@/features/infrastructure/components/managed-instances-panel"

export const metadata: Metadata = { title: "Managed instances" }

export default function ManagedInstancesPage() {
  return (
    <Page width="wide">
      <PageHeader
        title="Managed instances"
        description="Create, inspect and operate managed compute from your Deplogram workspace."
      />
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 p-3">
        <p className="text-sm text-muted-foreground">Managed compute is billed through Deplogram's platform infrastructure account. Estimates are reconciled from NairaCloud usage records.</p>
        <Link href="/dashboard/infrastructure/resources" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
          View all compute resources
        </Link>
      </div>
      <ManagedInstancesPanel />
    </Page>
  )
}

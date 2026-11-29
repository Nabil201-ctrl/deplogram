import type { Metadata } from "next"
import Link from "next/link"
import { Page, PageHeader } from "@/components/app-shell/page"
import { InfrastructureResourcesList } from "@/features/infrastructure/components/resources-list"

export const metadata: Metadata = { title: "Compute resources" }

export default function InfrastructureResourcesPage() {
  return (
    <Page width="narrow">
      <PageHeader title="Compute resources" description="View compute resources assigned to your Deplogram workspace." />
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 p-3">
        <p className="text-sm text-muted-foreground">Need to provision or control a managed instance?</p>
        <Link href="/dashboard/infrastructure/instances" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
          Manage instances
        </Link>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 p-3">
        <p className="text-sm text-muted-foreground">Build, request and storage limits are tracked separately from compute inventory.</p>
        <Link
          href="/dashboard/usage"
          className="text-sm font-medium underline underline-offset-4 hover:text-foreground"
        >
          View usage & limits
        </Link>
      </div>
      <InfrastructureResourcesList />
    </Page>
  )
}
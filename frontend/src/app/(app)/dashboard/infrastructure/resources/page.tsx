import type { Metadata } from "next"
import { Page, PageHeader } from "@/components/app-shell/page"
import { InfrastructureResourcesList } from "@/features/infrastructure/components/resources-list"

export const metadata: Metadata = { title: "Compute resources" }

export default function InfrastructureResourcesPage() {
  return (
    <Page width="narrow">
      <PageHeader title="Compute resources" description="View the compute resources managed within this Deplogram workspace." />
      <InfrastructureResourcesList />
    </Page>
  )
}
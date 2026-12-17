import type { Metadata } from "next"

import { Page, PageHeader } from "@/components/app-shell/page"
import { UtilitiesIndex } from "@/features/utilities/components/utilities-index"

export const metadata: Metadata = { title: "Utilities" }

export default function UtilitiesPage() {
  return (
    <Page width="wide">
      <PageHeader title="Utilities" description="Format data, test patterns, and inspect incoming requests." />
      <UtilitiesIndex />
    </Page>
  )
}

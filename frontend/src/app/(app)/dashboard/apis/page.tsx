import type { Metadata } from "next"
import { ApiNav } from "@/features/apis/components/api-nav"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Icon } from "@/components/shared/icon"
import { buttonVariants } from "@/components/ui/button"
import { ApisOverview } from "@/features/apis/components/apis-overview"

export const metadata: Metadata = { title: "APIs" }

export default function ApisPage() {
  return (
    <Page width="wide">
      <PageHeader
        title="APIs"
        description="Track email requests, monitor usage, and connect your app."
        actions={
          <Link href="/dashboard/apis/email" className={buttonVariants()}>
            <Icon name="mail" /> Open email builder
          </Link>
        }
      >
        <ApiNav active="overview" />
      </PageHeader>
      <ApisOverview />
    </Page>
  )
}

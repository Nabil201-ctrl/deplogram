import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"

import { buttonVariants } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import { Page, PageHeader } from "@/components/app-shell/page"
import { NewDeployment } from "@/features/deploy/components/new-deployment"

export const metadata: Metadata = {
  title: "New deployment",
}

export default function NewDeploymentPage() {
  return (
    <Page width="default" className="max-w-5xl">
      <PageHeader
        title="New deployment"
        description="Choose a GitHub repository, review the build settings, and deploy."
        actions={
          <Link href="/dashboard/codepad" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Icon name="code" size="xs" />
            Open CodePad
          </Link>
        }
      />
      {/* The chosen repository lives in the URL (useSearchParams). */}
      <Suspense>
        <NewDeployment />
      </Suspense>
    </Page>
  )
}

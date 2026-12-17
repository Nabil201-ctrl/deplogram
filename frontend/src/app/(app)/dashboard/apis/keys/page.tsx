import { Suspense } from "react"
import type { Metadata } from "next"
import { ApiNav } from "@/features/apis/components/api-nav"

import { Page, PageHeader, PageSection } from "@/components/app-shell/page"
import { Callout } from "@/components/feedback"
import { ApiKeysTable, NewApiKeyButton } from "@/features/apis/components/api-keys"

export const metadata: Metadata = { title: "API keys" }

export default function ApiKeysPage() {
  return (
    <Page width="wide">
      <PageHeader
        title="API keys"
        description="Manage the keys your applications use to access the Email API."
        actions={
          <Suspense>
            <NewApiKeyButton />
          </Suspense>
        }
      >
        <ApiNav active="keys" />
      </PageHeader>
      <ApiKeysTable />
      <PageSection>
        <Callout tone="info" icon="lock" title="Keep live keys on your server">
          Store keys in server environment variables. If a key is exposed, revoke it and create a replacement.
        </Callout>
      </PageSection>
    </Page>
  )
}

import { Suspense } from "react"
import type { Metadata } from "next"

import { Page, PageHeader } from "@/components/app-shell/page"
import { NewPadButton, NewPadDialog, PadsList } from "@/features/codepad/components/pads-list"

export const metadata: Metadata = { title: "CodePad" }

export default function CodepadPage() {
  return (
    <Page>
      <PageHeader
        title="CodePad"
        description="Write, run, and deploy code from your browser."
        actions={<NewPadButton />}
      />
      <PadsList />
      {/* Reads ?new from the URL, so it needs its own Suspense boundary. */}
      <Suspense>
        <NewPadDialog />
      </Suspense>
    </Page>
  )
}

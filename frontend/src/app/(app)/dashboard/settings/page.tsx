import type { Metadata } from "next"

import { Page, PageHeader } from "@/components/app-shell/page"
import { GeneralSettings } from "@/features/account/components/general-settings"

export const metadata: Metadata = {
  title: "Settings",
}

export default function GeneralSettingsPage() {
  return (
    <Page width="narrow" className="pt-5 sm:pt-6">
      <PageHeader title="General" description="Your identity, workspace preferences, and defaults." />
      <GeneralSettings />
    </Page>
  )
}

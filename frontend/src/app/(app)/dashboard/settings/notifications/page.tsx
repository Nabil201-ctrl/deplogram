import type { Metadata } from "next"

import { Page, PageHeader } from "@/components/app-shell/page"
import { NotificationSettings } from "@/features/account/components/notification-settings"

export const metadata: Metadata = {
  title: "Notifications",
}

export default function NotificationSettingsPage() {
  return (
    <Page width="narrow" className="pt-5 sm:pt-6">
      <PageHeader title="Notifications" description="Choose which deployment, usage, and security alerts Deplogram sends you." />
      <NotificationSettings />
    </Page>
  )
}

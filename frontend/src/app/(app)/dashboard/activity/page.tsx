import type { Metadata } from "next"

import { Page, PageHeader } from "@/components/app-shell/page"
import { ActivityFeed } from "@/features/activity/components/activity-feed"

export const metadata: Metadata = {
  title: "Activity",
}

export default function ActivityPage() {
  return (
    <Page>
      <PageHeader title="Activity" description="Track deployments and changes to environment variables and project settings." />
      <ActivityFeed />
    </Page>
  )
}

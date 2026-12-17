import type { Metadata } from "next"

import { UtilityPage } from "@/features/utilities/components/utility-page"
import { CronHelper } from "@/features/utilities/components/cron-helper"

export const metadata: Metadata = { title: "Cron helper" }

export default function CronHelperPage() {
  return (
    <UtilityPage id="cron">
      <CronHelper />
    </UtilityPage>
  )
}

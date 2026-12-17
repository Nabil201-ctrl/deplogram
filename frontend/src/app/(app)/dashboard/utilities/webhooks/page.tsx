import type { Metadata } from "next"

import { UtilityPage } from "@/features/utilities/components/utility-page"
import { WebhookTester } from "@/features/utilities/components/webhook-tester"

export const metadata: Metadata = { title: "Webhook tester" }

export default function WebhookTesterPage() {
  return (
    <UtilityPage id="webhooks">
      <WebhookTester />
    </UtilityPage>
  )
}

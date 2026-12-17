import type { Metadata } from "next"

import { UtilityPage } from "@/features/utilities/components/utility-page"
import { JsonFormatter } from "@/features/utilities/components/json-formatter"

export const metadata: Metadata = { title: "JSON formatter" }

export default function JsonFormatterPage() {
  return (
    <UtilityPage id="json">
      <JsonFormatter />
    </UtilityPage>
  )
}

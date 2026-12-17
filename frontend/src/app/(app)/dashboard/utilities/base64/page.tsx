import type { Metadata } from "next"

import { UtilityPage } from "@/features/utilities/components/utility-page"
import { Base64Tool } from "@/features/utilities/components/base64-tool"

export const metadata: Metadata = { title: "Base64" }

export default function Base64ToolPage() {
  return (
    <UtilityPage id="base64">
      <Base64Tool />
    </UtilityPage>
  )
}

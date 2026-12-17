import type { Metadata } from "next"

import { UtilityPage } from "@/features/utilities/components/utility-page"
import { JwtDecoder } from "@/features/utilities/components/jwt-decoder"

export const metadata: Metadata = { title: "JWT decoder" }

export default function JwtDecoderPage() {
  return (
    <UtilityPage id="jwt">
      <JwtDecoder />
    </UtilityPage>
  )
}

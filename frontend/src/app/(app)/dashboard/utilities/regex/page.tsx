import type { Metadata } from "next"

import { UtilityPage } from "@/features/utilities/components/utility-page"
import { RegexTester } from "@/features/utilities/components/regex-tester"

export const metadata: Metadata = { title: "Regex tester" }

export default function RegexTesterPage() {
  return (
    <UtilityPage id="regex">
      <RegexTester />
    </UtilityPage>
  )
}

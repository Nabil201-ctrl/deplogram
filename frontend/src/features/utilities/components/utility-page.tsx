import type { ReactNode } from "react"

import { Page, PageHeader } from "@/components/app-shell/page"
import { utilityList, type UtilityId } from "@/features/utilities/utilities"
import { LocalBadge, UtilitySwitcher } from "./utility-shell"

export function UtilityPage({ id, children }: { id: UtilityId; children: ReactNode }) {
  const tool = utilityList.find((item) => item.id === id)!
  return (
    <Page width="wide">
      <PageHeader
        back={{ href: "/dashboard/utilities", label: "Utilities" }}
        title={tool.title}
        description={tool.description}
        meta={tool.local && <LocalBadge />}
        actions={<UtilitySwitcher current={id} />}
      />
      {children}
    </Page>
  )
}

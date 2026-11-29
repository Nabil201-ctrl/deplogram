import type { Metadata } from "next"

import { Page, PageHeader } from "@/components/app-shell/page"
import { InfrastructureSshKeysManager } from "@/features/infrastructure/components/ssh-keys-manager"

export const metadata: Metadata = {
  title: "Infrastructure SSH keys",
}

export default function InfrastructureSshKeysPage() {
  return (
    <Page width="narrow">
      <PageHeader
        title="Infrastructure SSH keys"
        description="Manage the public keys used to access compute resources across this workspace."
      />
      <InfrastructureSshKeysManager />
    </Page>
  )
}

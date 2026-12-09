import type { Metadata } from "next"

import { Page, PageHeader, PageSection } from "@/components/app-shell/page"
import { Callout } from "@/components/feedback"
import { AddSshKeyButton, InfrastructureSshKeysManager } from "@/features/infrastructure/components/ssh-keys-manager"

export const metadata: Metadata = {
  title: "Infrastructure SSH keys",
}

export default function InfrastructureSshKeysPage() {
  return (
    <Page>
      <PageHeader
        title="Infrastructure SSH keys"
        description="Public keys authorised on servers provisioned in this workspace."
        actions={<AddSshKeyButton />}
      />
      <InfrastructureSshKeysManager />
      <PageSection>
        <Callout tone="info" icon="lock" title="Public keys only">
          Register your OpenSSH public key once and attach it to new instances automatically. Never paste a private key — supports Ed25519, RSA, ECDSA, and security-key formats.
        </Callout>
      </PageSection>
    </Page>
  )
}

import type { Metadata } from "next"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Icon } from "@/components/shared/icon"
import { AddSshKeyButton, InfrastructureSshKeysManager } from "@/features/infrastructure/components/ssh-keys-manager"

export const metadata: Metadata = { title: "Infrastructure SSH keys" }

export default function InfrastructureSshKeysPage() {
  return (
    <Page>
      <PageHeader
        title="SSH keys"
        description="Manage the public keys that grant access to your workspace’s servers."
        actions={<AddSshKeyButton />}
      />
      <section className="workspace-grid flex items-center gap-4 rounded-2xl border border-border/70 bg-card p-5 shadow-sm sm:gap-7 sm:p-6">
        <svg aria-hidden viewBox="0 0 110 62" className="hidden w-28 shrink-0 text-brand sm:block">
          <path fill="currentColor" fillRule="evenodd" d="M12 12H22V4H47V12H56V23H104V41H94V50H83V41H75V48H65V41H56V51H47V59H22V51H12V41H4V22H12ZM21 23V40H38V23Z" />
          {[0,1,2,3,4,5].map((i) => <rect key={i} x={48 + 9 * i} y="29" width="5" height="5" className="fill-background motion-safe:animate-pulse" style={{ animationDelay: `${i * -230}ms` }} />)}
        </svg>
        <div className="grid gap-1">
          <h2 className="text-base font-medium tracking-tight">Use your public key</h2>
          <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">Copy the contents of your <code className="text-foreground">.pub</code> file. Keep the private key on your device. You can use Ed25519, RSA, ECDSA, or a hardware security key.</p>
          <Link href="/dashboard/instances" className="mt-2 inline-flex w-fit items-center gap-1.5 text-sm font-medium hover:text-brand-ink">View instances <Icon name="arrow-right" size="xs" /></Link>
        </div>
      </section>
      <InfrastructureSshKeysManager />
    </Page>
  )
}

import type { Metadata } from "next"

import { Page, PageHeader } from "@/components/app-shell/page"
import { DeleteAccount } from "@/features/account/components/delete-account"

export const metadata: Metadata = {
  title: "Delete account",
}

export default function DeleteAccountPage() {
  return (
    <Page width="narrow" className="pt-5 sm:pt-6">
      <PageHeader title="Delete account" description="Review what will be erased and permanently close your account." />
      <DeleteAccount />
    </Page>
  )
}

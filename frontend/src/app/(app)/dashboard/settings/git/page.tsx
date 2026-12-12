import type { Metadata } from "next"

import { Page, PageHeader } from "@/components/app-shell/page"
import { GitSettings } from "@/features/account/components/git-settings"

export const metadata: Metadata = {
  title: "Git connections",
}

export default async function GitSettingsPage({ searchParams }: {
  searchParams: Promise<{ connected?: string; error?: string }>
}) {
  const { connected, error } = await searchParams
  return (
    <Page width="narrow">
      <PageHeader title="Git connections" description="The GitHub account your projects deploy from." />
      <GitSettings result={error ? "error" : connected === "1" ? "connected" : undefined} />
    </Page>
  )
}

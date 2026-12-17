"use client"

import type * as React from "react"

import type { ApiId } from "@/features/apis/apis"
import { RecentRequests } from "@/features/apis/components/api-parts"
import { EmailTry } from "@/features/apis/components/api-try"
import { PageSection } from "@/components/app-shell/page"

const tries: Record<ApiId, React.ComponentType> = { email: EmailTry }

/** Request builder and recent activity for one API. */
export function ApiDetail({ api }: { api: ApiId }) {
  const Try = tries[api]
  return (
    <>
      <Try />
      <PageSection title="Recent requests" description="Latest requests across all keys.">
        <RecentRequests api={api} />
      </PageSection>
    </>
  )
}

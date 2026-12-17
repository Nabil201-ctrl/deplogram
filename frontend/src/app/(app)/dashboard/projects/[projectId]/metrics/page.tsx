import type { Metadata } from "next"

import { Page } from "@/components/app-shell/page"
import { ProjectMetrics } from "@/features/projects/components/project-metrics"

export const metadata: Metadata = {
  title: "Metrics",
}

export default async function ProjectMetricsPage({ params, searchParams }: PageProps<"/dashboard/projects/[projectId]/metrics">) {
  const { projectId } = await params
  const { padId } = await searchParams
  return (
    <Page width="wide">
      <ProjectMetrics projectId={projectId} padId={typeof padId === "string" ? padId : undefined} />
    </Page>
  )
}

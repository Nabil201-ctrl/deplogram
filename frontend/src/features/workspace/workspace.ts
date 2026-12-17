import { queryOptions, useQuery } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"

/** Plans are defined by limits, not metering (brief §6). */
export const planSchema = z.enum(["free", "starter", "basic", "standard", "pro", "plus", "enterprise"])
export type Plan = z.infer<typeof planSchema>

export const planLabel: Record<Plan, string> = {
  free: "Free",
  starter: "Starter",
  basic: "Basic",
  standard: "Standard",
  pro: "Pro",
  plus: "Plus",
  enterprise: "Enterprise",
}

export const workspaceSchema = z.object({
  id: z.string(),
  /** Workspace name supplied by the API. */
  name: z.string(),
  kind: z.enum(["personal", "team"]).catch("personal"),
  plan: planSchema.catch("free"),
})

export type Workspace = z.infer<typeof workspaceSchema>

export const workspaceKeys = {
  all: ["workspace"] as const,
  current: () => [...workspaceKeys.all, "current"] as const,
}

export const currentWorkspaceQuery = () =>
  queryOptions({
    queryKey: workspaceKeys.current(),
    queryFn: () => apiFetch("/v1/workspace", { schema: workspaceSchema }),
    // Changes rarely — plan upgrades invalidate it explicitly.
    staleTime: 5 * 60_000,
  })

export function useCurrentWorkspace() {
  return useQuery(currentWorkspaceQuery())
}

const isGeneratedIdName = (name: string, viewerId?: string) => {
  const trimmed = name.trim()
  if (!trimmed) return true
  if (/^(user|usr|ws|workspace)_[a-z0-9]+/i.test(trimmed)) return true
  if (viewerId && trimmed.startsWith(viewerId)) return true
  return false
}

/** Human-friendly workspace label; replaces leaked raw ID slugs (e.g. "user_..."). */
export function workspaceDisplayName(
  workspace?: Pick<Workspace, "name" | "kind"> | null,
  viewer?: { id?: string; name?: string | null; email?: string | null } | null,
): string {
  const raw = workspace?.name?.trim()
  if (raw && !(workspace?.kind === "personal" && raw === "Your Galley") && !isGeneratedIdName(raw, viewer?.id)) return raw
  const viewerName = viewer?.name?.trim()
  if (viewerName) return viewerName
  const emailPrefix = viewer?.email?.split("@")[0]?.trim()
  if (emailPrefix) return emailPrefix
  return "Workspace"
}

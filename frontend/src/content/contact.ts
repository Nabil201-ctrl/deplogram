import { siteConfig } from "@/lib/site"
import type { IconName } from "@/content/types"

export const contactTopics = [
  { value: "general", label: "General question" },
  { value: "support", label: "Technical support" },
  { value: "enterprise", label: "Enterprise & custom limits" },
  { value: "partnership", label: "Partnership" },
  { value: "press", label: "Press" },
] as const

export type ContactTopic = (typeof contactTopics)[number]["value"]

export function isContactTopic(value: unknown): value is ContactTopic {
  return contactTopics.some((topic) => topic.value === value)
}

export const contactChannels: readonly { title: string; description: string; email: string; icon: IconName }[] = [
  {
    title: "Hello & Support",
    description: "Questions about Deplogram, workspaces, or deployments.",
    email: siteConfig.emails.hello,
    icon: "mail",
  },
  {
    title: "Enterprise & partnerships",
    description: "Dedicated compute, higher limits, and custom infrastructure.",
    email: siteConfig.emails.sales,
    icon: "handshake",
  },
]

import { siteConfig } from "@/lib/site"
import type { FeatureItem } from "@/content/types"

export const aboutCopy = {
  hero: {
    title: "About *Deplogram.*",
    description: `A developer cloud built by ${siteConfig.operator} for teams and independent developers.`,
  },
  story: {
    title: "Why we built *Deplogram.*",
    paragraphs: [
      "We wanted the first step after writing an app to be sharing it. Setting up a server, routing traffic and managing certificates can take longer than building the first version.",
      "With Deplogram, you choose a repository and review the build settings. We run your app and give you an HTTPS address you can share.",
    ],
  },
  quote: "Our goal is to make the hundredth deployment as straightforward as the first.",
} as const

/** Product principles, written for developers. */
export const principles: readonly FeatureItem[] = [
  {
    title: "Lightweight over bloated",
    description: "A focused set of cohesive tools instead of a sprawling catalogue of cloud services.",
    icon: "feather",
  },
  {
    title: "Developer clarity",
    description: "Every control uses direct, technical language — mono for machine values, plain English for everything else.",
    icon: "terminal",
  },
  {
    title: "Eight reliable runtimes",
    description: "Vite, Next.js, Node.js, Python, PHP, Go, Static Sites, and Docker — engineered for rock-solid builds.",
    icon: "layers",
  },
  {
    title: "Complexity stays underneath",
    description: "Builds, container orchestration, TLS routing, logs, and health checks are handled automatically.",
    icon: "server",
  },
  {
    title: "Explicit states",
    description: "A passing build is never disguised as a healthy rollout. Every failure tells you exactly where it happened.",
    icon: "activity",
  },
  {
    title: "Isolated workloads",
    description: "Every deployment runs isolated with encrypted secrets and preserved artifacts for instant rollbacks.",
    icon: "container",
  },
]

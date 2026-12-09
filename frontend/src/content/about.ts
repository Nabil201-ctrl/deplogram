import type { FeatureItem } from "@/content/types"

export const aboutCopy = {
  hero: {
    title: "About *Deplogram.*",
    description:
      "Deplogram is a lightweight developer cloud built by NairaCloud for builders who want to move from commit to production without wrestling a sprawling cloud console.",
  },
  story: {
    title: "A focused developer cloud.",
    paragraphs: [
      "Shipping an app shouldn't require learning dozens of IAM policies, VPC settings, and unrelated cloud services before your first endpoint answers a request.",
      "Deplogram keeps deployment at the centre: connect GitHub, pick one of eight battle-tested runtimes, review the detected configuration, and watch your build stream to a live HTTPS URL. Right beside your projects sit CodePad, Storage, six daily utilities, and four ready-to-call APIs.",
      "Deplogram v1.0 is officially live — create your account and start shipping on reliable, managed infrastructure today.",
    ],
  },
  quote: "A calm, visual experience on the surface — backed by dependable deployment infrastructure underneath.",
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

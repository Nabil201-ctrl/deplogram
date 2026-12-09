export type RoadmapStatus = "done" | "now" | "next" | "later"

export const roadmapStatusLabel: Record<RoadmapStatus, string> = {
  done: "Shipped",
  now: "Live now",
  next: "Up next",
  later: "Planned",
}

export type RoadmapPhase = {
  phase: string
  name: string
  title: string
  status: RoadmapStatus
  description: string
  items: readonly string[]
}

export const roadmap: readonly RoadmapPhase[] = [
  {
    phase: "01",
    name: "Core Engine",
    title: "Deployment pipeline & eight runtimes",
    status: "done",
    description: "GitHub repo import, monorepo root picking, runtime auto-detection, live build logs, and explicit deployment lifecycle states.",
    items: [
      "Vite, Next.js, Node.js, Python, PHP, Go, Static Sites & Docker",
      "Explicit lifecycle (QUEUED → BUILDING → BUILT → DEPLOYING → RUNNING)",
      "Managed free-tier compute auto-allocation & instant HTTPS routing",
    ],
  },
  {
    phase: "02",
    name: "Your Galley",
    title: "Unified developer workspace",
    status: "done",
    description: "Everything developers reach for daily, sitting directly beside their live projects and deployments.",
    items: [
      "CodePad in-browser editor with Run, Preview & Deploy",
      "Workspace Storage with folders, uploads & usage meters",
      "Encrypted environment variables with .env drag-and-drop import",
      "Six browser utilities & four workspace APIs on one key",
    ],
  },
  {
    phase: "03",
    name: "Launch v1.0",
    title: "Official public launch",
    status: "now",
    description: "Open sign-ups with GitHub & Google authentication, real-time traffic and compute telemetry, and production stability.",
    items: [
      "Open account creation — no waitlist",
      "Live traffic overview, activity feed & compute telemetry",
      "Instant redeploy and build-artifact preservation",
    ],
  },
  {
    phase: "04",
    name: "Scale",
    title: "Teams, custom domains & multi-region",
    status: "next",
    description: "Expanding collaboration and edge reach while keeping the interface calm and fast.",
    items: [
      "Team workspaces with role-based permissions",
      "Custom domains with automated TLS renewal",
      "Multi-region compute targets & preview deployments per PR",
    ],
  },
]

/** Transparent scope boundaries as of v1.0 launch. */
export const notYet: readonly string[] = [
  "Team workspaces & RBAC (shipping in Phase 04)",
  "Automated custom domain TLS provisioning",
  "Legacy shared hosting (cPanel, WordPress)",
]

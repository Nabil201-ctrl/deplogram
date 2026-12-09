import type { IconName } from "@/content/types"

/**
 * Official-launch homepage and marketing copy.
 * Visual-first: short, scannable headlines and labels that pair with live animated illustrations.
 * `*word*` in a title renders in the brand ink (`--brand-ink`).
 */
export const homeCopy = {
  hero: {
    headline: "Deploy production apps.\nZero cloud clutter.",
    description:
      "Connect GitHub, pick a runtime, and ship to a live HTTPS URL in seconds.",
    primaryCta: "Start deploying",
    secondaryCta: "Explore Deploy",
  },
  trust: {
    lead: "Ship on",
    highlight: "8 production runtimes.",
    tail: "From a solo weekend project to a full production stack.",
    includedLabel: "Included underneath:",
    capabilities: [
      { label: "Zero-config", icon: "scan-search" as IconName },
      { label: "Live logs", icon: "scroll-text" as IconName },
      { label: "TLS routing", icon: "shield" as IconName },
      { label: "CodePad", icon: "code" as IconName },
      { label: "Storage", icon: "database" as IconName },
      { label: "One-key APIs", icon: "plug" as IconName },
    ],
  },
  bento: {
    title: "More than *deployment.*",
    description:
      "Every stage from commit to live traffic is observable, animated in real time, and wired into one cohesive platform.",
    cta: { label: "Explore Deploy", href: "/deploy" },
    cards: {
      pipeline: {
        title: "Explicit Build Pipeline",
        description: "Watch commits move through QUEUED, BUILDING, BUILT, DEPLOYING and RUNNING — zero guesswork.",
        meta: "5 lifecycle states",
        href: "/deploy",
      },
      telemetry: {
        title: "Live Traffic & Telemetry",
        description: "Per-second request bars, latency, error rates, and container CPU/RAM right beside every project.",
        meta: "Real-time stream",
        href: "/deploy",
      },
      detect: {
        title: "Zero-Config Detection",
        description: "Point at any repository or monorepo folder — we detect your runtime, commands, and .env keys.",
        meta: "Instant inspect",
        href: "/runtimes",
      },
      runtimes: {
        title: "Eight Production Runtimes",
        description: "Vite, Next.js, Node.js, Python, PHP, Go, Static Sites, and Docker — dependable out of the box.",
        meta: "8 runtimes",
        href: "/runtimes",
      },
      routing: {
        title: "Instant HTTPS & Edge Routing",
        description: "Every live deployment automatically receives a routed TLS endpoint on *.deplogram.app.",
        meta: "TLS included",
        href: "/deploy",
      },
    },
  },
  ship: {
    title: "Built for *how you ship.*",
    description:
      "Push from GitHub, write directly inside CodePad, or bring a Dockerfile — every path runs on the same reliable engine.",
    workflows: [
      {
        id: "git" as const,
        eyebrow: "GitHub Integration",
        title: "Push to deploy",
        description: "Connect public or private repos. Pick a branch or subdirectory, and every push ships automatically.",
        href: "/deploy",
      },
      {
        id: "codepad" as const,
        eyebrow: "CodePad Editor",
        title: "Write & ship in browser",
        description: "Prototype an API or landing page in a full Monaco editor with Run, Preview, and one-click Deploy.",
        href: "/codepad",
      },
      {
        id: "docker" as const,
        eyebrow: "Container Native",
        title: "Bring any Dockerfile",
        description: "Custom binaries, background workers, or niche stacks — if it runs in a container, it runs here.",
        href: "/runtimes#docker",
      },
    ],
    deepDives: {
      secrets: {
        title: "Encrypted secrets & one-key APIs",
        description:
          "Import an entire .env file with live diff preview, and call OTP, Email, Image, and QR APIs with a single workspace key.",
        href: "/tools",
      },
      rollbacks: {
        title: "Safe rollouts & instant rollbacks",
        description:
          "Every build artifact is preserved. If a release misbehaves, roll back to a proven deployment in one click.",
        href: "/deploy",
      },
    },
  },
  suite: {
    title: "Everything in *Your Galley.*",
    description: "Your deployments sit front and centre — backed by the everyday tools developers actually open.",
    items: [
      {
        id: "codepad" as const,
        title: "CodePad",
        description: "In-browser editor with live Run, Preview, and Deploy.",
        href: "/codepad",
      },
      {
        id: "storage" as const,
        title: "Storage",
        description: "Folders, instant uploads, and usage meters beside your apps.",
        href: "/storage",
      },
      {
        id: "utilities" as const,
        title: "Developer Utilities",
        description: "JSON, JWT, Base64, Regex, Cron, and Webhook inspector.",
        href: "/tools#utilities",
      },
      {
        id: "apis" as const,
        title: "Platform APIs",
        description: "OTP, transactional Email, Image transform, and QR codes.",
        href: "/tools#apis",
      },
    ],
  },
  runtimes: {
    eyebrow: "Vite · Next.js · Node.js · Python · PHP · Go · Static Sites · Docker",
  },
  deploy: {
    eyebrow: "Deploy",
    title: "From repository to *live URL* in seconds.",
    description:
      "Connect GitHub, verify the detected runtime and settings, and watch your deployment stream live with full logs and health checks.",
  },
  lifecycle: {
    eyebrow: "Deployment lifecycle",
    title: "A successful build is not a running deployment.",
    description:
      "Deployments move through QUEUED, BUILDING, BUILT, DEPLOYING and RUNNING, with explicit failure states so you always know which stage needs attention.",
  },
  galley: {
    eyebrow: "Your Galley",
    title: "One workspace for every project.",
    description:
      "Projects, deployments, CodePad, storage, utilities, APIs and settings — engineered for speed and clarity.",
  },
  codepad: {
    eyebrow: "CodePad",
    title: "Write, run, and deploy *without leaving the browser.*",
    description:
      "A serious in-browser editor built on Monaco. Run code, preview live output, save snapshots, and deploy straight to production.",
  },
  storage: {
    eyebrow: "Storage",
    title: "Object & file storage *beside your projects.*",
    description:
      "Upload assets, organise folders, search instantly, and track workspace storage usage without spinning up a separate cloud bucket.",
  },
  tools: {
    eyebrow: "Utilities & APIs",
    title: "Six utilities and four APIs, *ready on day one.*",
    description:
      "Everyday developer utilities in your browser and production OTP, Email, Image, and QR APIs behind a single workspace key.",
  },
  principles: {
    eyebrow: "Principles",
    title: "Built to be dependable.",
    description: "The architectural decisions behind Deplogram — and the cloud complexity we deliberately keep out of your way.",
  },
  roadmap: {
    eyebrow: "Roadmap",
    title: "Shipped in v1.0, and *what comes next.*",
    description: "Deplogram is live. Here is everything available today and what we are building next.",
  },
  cta: {
    title: "Deploy your first app today.",
    description:
      "Create a free account, connect your GitHub repository, and go from commit to a live HTTPS URL in under a minute.",
    primary: "Start deploying",
    secondary: "Explore Deploy",
  },
  faq: {
    eyebrow: "FAQ",
    title: "Questions before you deploy.",
  },
} as const

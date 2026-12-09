export type FaqItem = {
  question: string
  answer: string
}

export const faq: readonly FaqItem[] = [
  {
    question: "How fast can I deploy my first app?",
    answer:
      "Create an account, connect GitHub, and select any repository. Deplogram auto-detects your runtime and build commands, provisions managed compute automatically on the free tier, and gives you a live HTTPS URL in under a minute.",
  },
  {
    question: "Which runtimes and frameworks are supported?",
    answer:
      "Eight production runtimes: Vite, Next.js, Node.js, Python, PHP, Go, Static Sites, and Docker. Monorepos are supported via root directory selection, and Docker lets you run virtually any custom workload.",
  },
  {
    question: "What happens if a build or deployment fails?",
    answer:
      "Every deployment moves through explicit states: QUEUED, BUILDING, BUILT, DEPLOYING, and RUNNING. Failures pinpoint the exact phase — BUILD_FAILED, DEPLOY_FAILED, or CRASHED — with live searchable logs and one-click rollback to your last healthy release.",
  },
  {
    question: "What is included inside Your Galley?",
    answer:
      "Alongside Git deployments, every workspace includes CodePad (an in-browser Monaco editor with Run, Preview, and Deploy), Storage (files and folders with usage tracking), six browser utilities (JSON, JWT, Base64, Regex, Cron, Webhooks), and four APIs (OTP, Email, Image transform, QR).",
  },
  {
    question: "Do I need to set up servers or configure DNS?",
    answer:
      "No. Deplogram handles builds, containers, port binding, TLS certificates, routing, and health checks automatically. Every deployment receives a live *.deplogram.app HTTPS endpoint out of the box.",
  },
  {
    question: "Can I deploy private GitHub repositories and manage secrets?",
    answer:
      "Yes. Both public and private GitHub repositories are supported, and environment variables are encrypted at rest — you can paste or import a .env file directly with a diff preview before deploying.",
  },
]

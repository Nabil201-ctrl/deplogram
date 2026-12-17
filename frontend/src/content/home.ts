/**
 * Official-launch homepage and marketing copy.
 * Visual-first: short, scannable headlines and labels that pair with live animated illustrations.
 * `*word*` in a title renders in the brand ink (`--brand-ink`).
 */
export const homeCopy = {
  hero: {
    headline: "Deploy your\napps from\nGitHub.",
  },
  trust: {
    title: "You write the code.",
    accent: "We run the servers.",
    description: "Deplogram handles builds, routing and HTTPS. You can trace each release to its commit, inspect the logs and see how your app performs under real traffic.",
  },
  intro: {
    title: "From commit to *production.*",
    description: "Connect your GitHub repo and choose a branch. On each push, Deplogram builds your app and serves it over HTTPS.",
  },
  bento: {
    title: "What happens after you *push?*",
    cards: {
      detect: {
        title: "Runtime detection",
        description: "Deplogram reads your project files to identify your runtime and suggest build and start commands.",
        href: "/runtimes",
      },
      pipeline: {
        title: "Build logs",
        description: "Follow each commit through the build. If a command fails, see exactly where it stopped.",
        href: "/deploy",
      },
      routing: {
        title: "Automatic HTTPS",
        description: "Every app gets a secure deplogram.app address. Deplogram handles routing and TLS certificates.",
        href: "/deploy",
      },
      telemetry: {
        title: "Live metrics",
        description: "Track requests, latency and errors alongside CPU and memory usage as traffic changes.",
        href: "/deploy",
      },
    },
  },
  ship: {
    title: "Three ways to *ship.*",
    workflows: [
      {
        name: "GitHub",
        icon: "github",
        description: "Connect a public or private repository. Choose a branch and, for a monorepo, the folder you want to deploy.",
        action: "Explore GitHub deployments",
        href: "/deploy",
      },
      {
        name: "CodePad",
        icon: "code",
        description: "Start with a blank file in your browser. Run your code, preview the result and deploy directly from the editor.",
        action: "Explore CodePad",
        href: "/codepad",
      },
      {
        name: "Docker",
        icon: "docker",
        description: "Use a Dockerfile when your app needs custom dependencies. Define the build steps and startup command yourself.",
        action: "See Docker support",
        href: "/runtimes#docker",
      },
    ],
    deepDives: [
      { icon: "lock", title: "Encrypted secrets", description: "Review changes before importing your .env file.", href: "/deploy" },
      { icon: "undo", title: "Deployment rollbacks", description: "Restore a previous release in one click.", href: "/deploy" },
    ],
  },
  suite: {
    title: "One workspace. *Four tools.*",
    items: [
      {
        id: "codepad",
        title: "CodePad",
        description: "Write, run and preview code in your browser.",
        href: "/codepad",
      },
      {
        id: "storage",
        title: "Storage",
        description: "Organize project files and track storage usage.",
        href: "/storage",
      },
      {
        id: "utilities",
        title: "Developer utilities",
        description: "Format JSON, inspect tokens and test webhooks.",
        href: "/tools#utilities",
      },
      {
        id: "apis",
        title: "Email API",
        description: "Send transactional email from your domain with templates and one workspace key.",
        href: "/tools#apis",
      },
    ],
  },
  runtimes: {
    eyebrow: "Vite · Next.js · Node.js · Python · PHP · Go · Static Sites · Docker",
  },
  deploy: {
    eyebrow: "Deploy",
    title: "Deploy from *GitHub.*",
    description: "Connect your GitHub repo, follow the build logs, and open your app at its own HTTPS address.",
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
    title: "Code in your *browser.*",
    description: "Open an editor in your browser. Write a few lines, preview the result, and deploy when you're ready.",
  },
  storage: {
    eyebrow: "Storage",
    title: "Storage for *assets and datasets.*",
    description: "Upload files, organize them into folders, and track space alongside the apps that use them.",
  },
  tools: {
    eyebrow: "Utilities & APIs",
    title: "Developer tools *and Email API.*",
    description: "Format JSON, inspect a webhook, or send transactional email with one workspace key.",
  },
  principles: {
    eyebrow: "Principles",
    title: "Built to be dependable.",
    description: "The architectural decisions behind Deplogram — and the cloud complexity we deliberately keep out of your way.",
  },
  cta: {
    title: "Ready to ship?",
    description:
      "Connect a GitHub repo and deploy your first app for free.",
    primary: "Start deploying",
    secondary: "Explore Deploy",
  },
  faq: {
    title: "Before you *deploy.*",
  },
} as const

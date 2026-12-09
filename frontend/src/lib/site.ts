/** Site-wide constants. Swap URLs here, not in components. */
export const siteConfig = {
  name: "Deplogram",
  /** The company Deplogram operates under. */
  operator: "NairaCloud",
  /** Hero line — the brand personality. */
  tagline: "Deploy code. Ship fast.",
  positioning: "The lightweight developer cloud.",
  description:
    "Build, deploy and run production apps on one lightweight developer cloud. Connect GitHub, choose from eight runtimes, and go live in seconds — with CodePad, Storage, Utilities and APIs in one workspace.",
  /** Search terms the site is written around — used for the keywords meta tag. */
  keywords: [
    "developer cloud",
    "deploy web apps",
    "app hosting",
    "deploy from GitHub",
    "Next.js hosting",
    "Node.js hosting",
    "Python hosting",
    "PHP hosting",
    "Go hosting",
    "Docker deployment",
    "static site hosting",
    "online code editor",
    "developer APIs",
    "platform as a service",
    "PaaS Africa",
  ],
  url: process.env.NEXT_PUBLIC_SITE_URL ?? "https://deplogram.app",
  /** Where projects are served — `<name>.deplogram.app`, as the backend issues them. */
  deployDomain: "deplogram.app",
  /** Primary onboarding URL for official launch. */
  launchUrl: "/signup",
  /** Backwards-compatible alias — points to sign-up now that the platform is live. */
  waitlistUrl: "/signup",
  emails: {
    hello: "hello@deplogram.app",
    sales: "sales@deplogram.app",
    support: "support@deplogram.app",
  },
} as const

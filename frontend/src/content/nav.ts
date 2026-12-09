import type { NavGroup, NavLink } from "@/content/types"

export const productMenu: readonly NavLink[] = [
  {
    label: "Deploy",
    href: "/deploy",
    description: "GitHub push to live HTTPS URL with real-time logs.",
    icon: "rocket",
  },
  {
    label: "Runtimes",
    href: "/runtimes",
    description: "Vite, Next.js, Node.js, Python, PHP, Go, Static Sites, Docker.",
    icon: "layers",
  },
  {
    label: "CodePad",
    href: "/codepad",
    description: "In-browser editor with Run, Save, Preview and Deploy.",
    icon: "code",
  },
  {
    label: "Storage",
    href: "/storage",
    description: "Workspace file & object storage right beside your apps.",
    icon: "database",
  },
  {
    label: "Utilities & APIs",
    href: "/tools",
    description: "Six everyday browser utilities and four APIs on one key.",
    icon: "wrench",
  },
]

export const mainNav: readonly NavLink[] = [
  { label: "Pricing", href: "/pricing" },
  { label: "Runtimes", href: "/runtimes" },
  { label: "Roadmap", href: "/roadmap" },
  { label: "Blog", href: "/blog" },
]

export const footerNav: readonly NavGroup[] = [
  {
    title: "Product",
    links: [
      { label: "Deploy", href: "/deploy" },
      { label: "Pricing", href: "/pricing" },
      { label: "Runtimes", href: "/runtimes" },
      { label: "CodePad", href: "/codepad" },
      { label: "Storage", href: "/storage" },
      { label: "Utilities & APIs", href: "/tools" },
    ],
  },
  {
    title: "Platform",
    links: [
      { label: "Create account", href: "/signup" },
      { label: "Sign in", href: "/signin" },
      { label: "Roadmap", href: "/roadmap" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About", href: "/about" },
      { label: "Blog", href: "/blog" },
      { label: "Contact", href: "/contact" },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Privacy policy", href: "/legal/privacy" },
      { label: "Terms of service", href: "/legal/terms" },
    ],
  },
]

import type { NavGroup, NavLink } from "@/content/types"

export const productMenu: readonly NavGroup[] = [
  {
    title: "Platform",
    links: [
      { label: "Deploy", icon: "git-branch", href: "/deploy" },
      { label: "CodePad", icon: "code", href: "/codepad" },
      { label: "Storage", icon: "database", href: "/storage" },
      { label: "Runtimes", icon: "layers", href: "/runtimes" },
    ],
  },
  {
    title: "Tools",
    links: [
      { label: "Toolbox", icon: "grid", href: "/tools" },
      { label: "Utilities", icon: "wrench", href: "/tools#utilities" },
      { label: "APIs", icon: "braces", href: "/tools#apis" },
    ],
  },
]

export const featuredWorkflow = {
  label: "Three ways to ship",
  href: "/#workflows",
}

export const mainNav: readonly NavLink[] = [
  { label: "Pricing", href: "/pricing" },
  { label: "About", href: "/about" },
  { label: "FAQ", href: "/#faq" },
  { label: "Contact", href: "/contact" },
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
      { label: "FAQ", href: "/#faq" },
      { label: "Create account", href: "/signup" },
      { label: "Sign in", href: "/signin" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About", href: "/about" },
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

"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import { cn } from "@/lib/utils"
import { Icon, type IconName } from "@/components/shared/icon"

const settingsTabs: readonly { href: string; label: string; icon: IconName; exact?: boolean; danger?: boolean }[] = [
  { href: "/dashboard/settings", label: "General", icon: "user", exact: true },
  { href: "/dashboard/settings/security", label: "Security", icon: "shield" },
  { href: "/dashboard/settings/notifications", label: "Notifications", icon: "bell" },
  { href: "/dashboard/settings/git", label: "Git connections", icon: "github" },
  { href: "/dashboard/settings/delete", label: "Delete account", icon: "trash", danger: true },
]

/** Horizontal pill navigation across all Settings sections, kept in sync with the Settings sidebar scope. */
export function SettingsNav() {
  const pathname = usePathname()

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-6 sm:px-6 sm:pt-8 lg:px-8">
      <nav
        aria-label="Settings sections"
        className="surface-sunken flex h-10 w-full items-center gap-1 overflow-x-auto rounded-full p-1 [scrollbar-width:none]"
      >
        {settingsTabs.map((tab) => {
          const active = tab.exact ? pathname === tab.href : pathname === tab.href || pathname.startsWith(`${tab.href}/`)
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex h-full shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                active
                  ? tab.danger
                    ? "surface-raised font-medium text-destructive"
                    : "surface-raised font-medium text-foreground"
                  : tab.danger
                    ? "text-muted-foreground hover:text-destructive"
                    : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon name={tab.icon} size="xs" filled={active} />
              <span>{tab.label}</span>
            </Link>
          )
        })}
      </nav>
    </div>
  )
}

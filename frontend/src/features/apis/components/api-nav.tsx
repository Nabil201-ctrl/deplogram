import Link from "next/link"

import { cn } from "@/lib/utils"
import { Icon } from "@/components/shared/icon"

const sections = [
  { id: "overview", href: "/dashboard/apis", label: "Overview", icon: "analytics" },
  { id: "email", href: "/dashboard/apis/email", label: "Email", icon: "mail" },
  { id: "keys", href: "/dashboard/apis/keys", label: "API keys", icon: "key-round" },
] as const

export function ApiNav({ active }: { active: (typeof sections)[number]["id"] }) {
  return (
    <nav aria-label="API workspace" className="-mb-5 flex flex-wrap items-center gap-x-5 sm:gap-x-8">
      {sections.map(({ id, href, label, icon }) => (
        <Link
          key={id}
          href={href}
          aria-current={active === id ? "page" : undefined}
          className={cn(
            "flex h-10 items-center gap-2 border-b-2 text-[0.8125rem] font-medium transition-colors",
            active === id ? "border-brand text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
          )}
        >
          <Icon name={icon} size="xs" className={cn("hidden sm:block", active === id && "text-brand-ink")} />
          {label}
        </Link>
      ))}
    </nav>
  )
}

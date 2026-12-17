import type * as React from "react"

import { cn } from "@/lib/utils"
import { Icon, type IconName } from "@/components/shared/icon"

/** A titled well: header bar with actions, then the content. */
export function Pane({
  title,
  icon,
  actions,
  className,
  bodyClassName,
  children,
}: {
  title: React.ReactNode
  icon?: IconName
  actions?: React.ReactNode
  className?: string
  bodyClassName?: string
  children: React.ReactNode
}) {
  return (
    <section className={cn("flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border/75 bg-card shadow-sm transition-colors focus-within:border-foreground/25", className)}>
      <header className="workspace-grid surface-band flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-border/65 py-1.5 pr-2 pl-4">
        {icon && <Icon name={icon} size="xs" className="text-brand-ink" />}
        <h2 className="min-w-0 truncate text-sm font-medium">{title}</h2>
        {actions && <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1">{actions}</div>}
      </header>
      <div className={cn("min-h-0 min-w-0 grow", bodyClassName)}>{children}</div>
    </section>
  )
}

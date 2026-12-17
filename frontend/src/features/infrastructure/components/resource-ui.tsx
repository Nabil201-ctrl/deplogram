import type { ReactNode } from "react"

import { Icon } from "@/components/shared/icon"
import { cn } from "@/lib/utils"

/** Each slab is an isometric layer of a server, with a row of activity lights. */
export function ServerStack({ active = true, className }: { active?: boolean; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 132 112" className={cn("pointer-events-none select-none", className)}>
      <path d="m4 70 62 31 62-31M4 82l62 31 62-31M4 58l62 31 62-31" fill="none" stroke="currentColor" opacity=".12" strokeDasharray="2 4" />
      {[2, 1, 0].map((i) => (
        <g key={i} transform={`translate(0 ${i * 19})`} strokeLinejoin="round" stroke="currentColor" strokeWidth=".8">
          <path d="M24 28 66 7l42 21v11L66 60 24 39Z" fill="var(--surface-sunken)" strokeOpacity=".2" />
          <path d="M24 28 66 49l42-21v11L66 60 24 39Z" fill={i === 1 && active ? "var(--brand)" : "var(--surface-raised)"} strokeOpacity=".28" />
          <path d="M24 28 66 7l42 21-42 21Z" fill="var(--surface-raised)" strokeOpacity=".32" />
          <path d="m66 49 42-21v11L66 60Z" fill="black" opacity=".25" />
          <path d="m31 37 14 7" strokeWidth="3" strokeDasharray="3 2" opacity=".5" />
          <path d="m90 43 11-5.5" stroke={active ? "var(--brand)" : "currentColor"} strokeWidth="3" strokeDasharray="3 2" className={active ? "motion-safe:animate-pulse" : "opacity-30"} style={{ animationDelay: `${i * -450}ms` }} />
        </g>
      ))}
      <g transform="matrix(1 .5 -1 .5 66 14)" fill={active ? "var(--brand)" : "currentColor"}>
        {[0, 1, 2, 3, 5, 6, 8, 9, 10, 11, 14].map((n) => (
          <rect key={n} x={n % 4 * 7} y={Math.floor(n / 4) * 7} width="5" height="5" className={active ? "motion-safe:animate-pulse" : "opacity-25"} style={{ animationDelay: `${-130 * n}ms` }} />
        ))}
      </g>
    </svg>
  )
}

export function ResourceFilters<T extends string>({ label, items, value, onChange }: {
  label: string
  items: { id: T; label: string; count: number | undefined }[]
  value: T
  onChange: (id: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border/70 bg-border/70 shadow-sm sm:grid-cols-5">
      {items.map((item, index) => {
        const selected = item.id === value
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(item.id)}
            className={cn(
              "relative flex min-w-0 items-center justify-between gap-1 bg-card px-4 py-3 text-left transition-colors hover:bg-muted focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:flex-col sm:items-start sm:gap-2 sm:py-4 lg:px-5",
              index === 0 && "col-span-2 sm:col-span-1",
              selected && "workspace-grid bg-[var(--surface-raised)] after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand",
            )}
          >
            <span className={cn("text-xs font-medium lg:text-sm", selected ? "text-foreground" : "text-muted-foreground")}>{item.label}</span>
            <span className="text-xl font-medium tracking-tight tabular-nums sm:text-2xl">{item.count ?? "–"}</span>
            <span aria-hidden className={cn("absolute right-4 bottom-5 hidden items-end gap-[3px] lg:flex", selected ? "text-brand" : "text-muted-foreground/25")}>
              {[1, 2, 3, 2, 4].map((h, i) => (
                <span key={i} className={cn("w-1 bg-[repeating-linear-gradient(to_top,currentColor_0_4px,transparent_4px_6px)]", selected && "motion-safe:animate-pulse")} style={{ height: h * 6, animationDelay: `${i * -200}ms` }} />
              ))}
            </span>
          </button>
        )
      })}
    </div>
  )
}

export function ResourceToolbar({ label, placeholder, value, onChange, children }: {
  label: string
  placeholder: string
  value: string
  onChange: (value: string) => void
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <label className="surface-sunken flex h-9 w-full min-w-0 items-center gap-2 rounded-full px-3.5 text-muted-foreground focus-within:ring-2 focus-within:ring-ring/50 sm:w-80">
        <Icon name="search" size="xs" />
        <input type="search" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground sm:text-sm" />
      </label>
      {children}
    </div>
  )
}

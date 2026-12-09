import Link from "next/link"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { type Plan, ngn, planSpecLine } from "@/lib/plans"
import { siteConfig } from "@/lib/site"

export function isFeaturedPlan(p: Plan): boolean {
  return p.slug === "starter"
}

const ram = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB` : `${mb} MB`)

function tierSpecs(plan: Plan): string[] {
  return [`${plan.cpu} vCPU`, `${ram(plan.ramMb)} RAM`, `${plan.totalStorageGb} GB storage`]
}

/** Compact, information-first plan cards matching the instance order flow. */
export function PricingGrid({
  plans,
  compact = false,
  limit,
}: {
  plans: Plan[]
  compact?: boolean
  /** Cap how many tiers to show (home teaser). */
  limit?: number
}) {
  const tiers = plans.slice(0, limit ?? undefined)

  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-3 sm:grid-cols-2",
        tiers.length >= 4 ? "xl:grid-cols-4" : "lg:grid-cols-3",
        tiers.length === 1 && "mx-auto max-w-md lg:grid-cols-1",
        tiers.length === 2 && "mx-auto max-w-3xl lg:grid-cols-2",
      )}
    >
      {tiers.map((plan) => {
        const featured = isFeaturedPlan(plan)
        const free = plan.priceNgn === 0
        const specs = tierSpecs(plan)
        const url = free ? "/signup" : siteConfig.waitlistUrl

        return (
          <article
            key={plan.slug}
            className={cn(
              "flex h-full min-w-0 flex-col rounded-2xl border bg-card p-5 transition-colors",
              featured ? "border-brand/50" : "border-border/70 hover:border-border",
            )}
          >
            <header className="flex min-w-0 items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-sm font-medium text-foreground">{plan.name}</h3>
                  {featured && (
                    <span className="rounded-full bg-brand/15 px-2 py-0.5 text-[10px] font-medium text-brand-ink">
                      Popular
                    </span>
                  )}
                  {free && (
                    <span className="surface-sunken rounded-full px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                      Free
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">Shared instance · Monthly</p>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-mono text-sm font-medium tabular-nums text-foreground">
                  {ngn(plan.priceNgn)}
                  <span className="text-xs font-normal text-muted-foreground">/mo</span>
                </p>
              </div>
            </header>

            <div className="mt-4 grid gap-2 border-t border-border/60 pt-3 text-xs">
              {specs.map((spec, index) => (
                <div key={spec} className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{index === 0 ? "CPU" : index === 1 ? "RAM" : "Storage"}</span>
                  <span className="font-mono tabular-nums text-foreground">{spec}</span>
                </div>
              ))}
            </div>

            <div className="mt-auto pt-4">
              <Link
                href={url}
                className={cn(
                  buttonVariants({ variant: featured ? "default" : "outline" }),
                  "w-full",
                )}
              >
                {free ? "Start free" : "Choose plan"}
              </Link>
            </div>
          </article>
        )
      })}
    </div>
  )
}

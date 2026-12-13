import Link from "next/link"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
<<<<<<< HEAD
import { formatBytes } from "@/lib/format"
import { type Plan, ngn } from "@/lib/plans"
import { siteConfig } from "@/lib/site"
=======
import { type Plan, ngn } from "@/lib/plans"
>>>>>>> 5ea7849 (Redesign Deplogram marketing pages, navigation, branding and light theme)

export function isFeaturedPlan(p: Plan): boolean {
  return p.slug === "starter"
}

const ram = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB` : `${mb} MB`)

function tierSpecs(plan: Plan) {
  return [
    { label: "CPU", value: `${plan.cpu} vCPU` },
    { label: "RAM", value: ram(plan.ramMb) },
    { label: "Total storage", value: `${plan.totalStorageGb} GiB` },
    { label: "Build artifacts", value: `${plan.buildArtifactStorageGb} GiB` },
    { label: "Object storage", value: `${plan.objectStorageGb} GiB` },
    { label: "Remaining disk", value: `${plan.remainingStorageGb} GiB` },
    { label: "Bandwidth", value: formatBytes(plan.bandwidthGb * 1000 ** 3) },
  ]
}

/** Compact, information-first plan cards matching the instance order flow. */
export function PricingGrid({
  plans,
  limit,
}: {
  plans: Plan[]
  /** Cap how many tiers to show (home teaser). */
  limit?: number
}) {
  const tiers = plans.slice(0, limit ?? undefined)

  const dimensions = ["cpu", "ramMb", "totalStorageGb"] as const
  const maxima = dimensions.map(key => Math.max(Number.EPSILON, ...tiers.map(plan => plan[key])))
  return (
    <div
      className={cn(
<<<<<<< HEAD
        "grid grid-cols-1 gap-3 sm:grid-cols-2",
        tiers.length >= 5 ? "lg:grid-cols-3 xl:grid-cols-5" : tiers.length === 4 ? "xl:grid-cols-4" : "lg:grid-cols-3",
=======
        "grid grid-cols-1 gap-px border bg-border sm:grid-cols-2",
        tiers.length >= 4 ? "xl:grid-cols-4" : "lg:grid-cols-3",
>>>>>>> 5ea7849 (Redesign Deplogram marketing pages, navigation, branding and light theme)
        tiers.length === 1 && "mx-auto max-w-md lg:grid-cols-1",
        tiers.length === 2 && "mx-auto max-w-3xl lg:grid-cols-2",
      )}
    >
      {tiers.map((plan) => {
        const featured = isFeaturedPlan(plan)
        const free = plan.priceNgn === 0
        const specs = tierSpecs(plan)

        return (
          <article
            key={plan.slug}
            className={cn(
              "flex h-full min-w-0 flex-col bg-background p-6 transition-colors",
              featured ? "shadow-[inset_0_3px_var(--brand)]" : "hover:bg-card",
            )}
          >
            <header className="flex min-w-0 flex-col items-start gap-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-heading text-xl font-medium text-foreground">{plan.name}</h3>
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
                <p className="font-heading text-2xl tracking-tight tabular-nums text-foreground">
                  {ngn(plan.priceNgn)}
                  <span className="text-xs font-normal text-muted-foreground">/mo</span>
                </p>
              </div>
            </header>

<<<<<<< HEAD
            <div className="mt-4 grid gap-2 border-t border-border/60 pt-3 text-xs">
              {specs.map(({ label, value }) => (
                <div key={label} className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{label}</span>
                  <span className="shrink-0 font-mono tabular-nums text-foreground">{value}</span>
=======
            <div className="my-6 grid gap-6 border-t border-border/60 pt-6 text-sm">
              {specs.map((spec, index) => (
                <div key={spec} className="grid grid-cols-[auto_1fr] items-center gap-3">
                  <span className="text-muted-foreground">{index === 0 ? "CPU" : index === 1 ? "RAM" : "Storage"}</span>
                  <span className="text-right font-mono tabular-nums text-foreground">{spec}</span>
                  <span aria-hidden="true" className="col-span-2 h-2 bg-muted [mask-image:repeating-linear-gradient(90deg,black_0_6px,transparent_6px_9px)]">
                    <span className="block h-full bg-brand" style={{ width: (plan[dimensions[index]] / maxima[index]) * 100 + "%" }} />
                  </span>
>>>>>>> 5ea7849 (Redesign Deplogram marketing pages, navigation, branding and light theme)
                </div>
              ))}
            </div>

            <div className="mt-auto pt-4">
              <Link
                href="/signup"
                className={cn(
                  buttonVariants({ variant: featured ? "default" : "outline" }),
                  "w-full",
                )}
              >
                {free ? "Start free" : "Create account"}
              </Link>
            </div>
          </article>
        )
      })}
    </div>
  )
}

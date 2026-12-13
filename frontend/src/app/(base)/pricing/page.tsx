import type { Metadata } from "next"

import { getPlans } from "@/lib/plans"
import { Chapter } from "@/components/marketing/chapter"
import { Icon } from "@/components/shared/icon"
import { CtaBand } from "@/components/marketing/cta-band"
import { SimpleHero } from "@/components/marketing/simple-hero"
import { PricingGrid } from "@/components/marketing/pricing-grid"

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "Compare monthly shared instance plans in naira, including CPU, memory, and storage.",
  alternates: { canonical: "/pricing" },
}

const INCLUDED = [
  "All your services on one shared cluster",
  "SSH access to your instance",
  "Ubuntu or Debian images",
  "Persistent NVMe storage",
  "Live usage metrics",
  "Browser console",
  "Invoices in naira",
]

export default async function PricingPage() {
  const plans = await getPlans()

  return (
    <>
      <SimpleHero
        symbol="pricing"
        title="Monthly plans in *naira.*" description="Choose the CPU, memory and storage your projects need."
        primary={{ label: "Compare plans", href: "#plans" }}
        secondary={{ label: "Contact us", href: "/contact" }}
      />

      <Chapter wide id="plans" label="Plan comparison" title="Choose your *capacity.*" description="Compare monthly costs and the resources shared by your services. Each bar shows capacity relative to the largest plan listed.">
        {plans ? (
          <PricingGrid plans={plans} />
        ) : (
          <div className="mx-auto max-w-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
            Live pricing is unreachable right now. Try again shortly.
          </div>
        )}
      </Chapter>
      <Chapter id="included" label="Every plan" title="Included from *day one.*" description="Choose a plan based on capacity. These features are available at every tier.">
        <ul className="grid sm:grid-cols-2">
          {INCLUDED.map(item => (
            <li key={item} className="flex items-center gap-3 border-b p-5 text-sm last:border-0 sm:odd:border-r sm:last:col-span-2 sm:last:border-0">
              <Icon name="check" className="text-brand-ink" />{item}
            </li>
          ))}
        </ul>
      </Chapter>
      <CtaBand
        title="Ready to deploy?"
        description="Pick a plan, connect your repository, and get a live URL. We handle the setup — you ship the code."
      />
    </>
  )
}

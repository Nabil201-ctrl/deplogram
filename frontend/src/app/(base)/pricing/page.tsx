import type { Metadata } from "next"

import { createMetadata } from "@/lib/metadata"
import { getPlans } from "@/lib/plans"
import { Container } from "@/components/shared/container"
import { SectionWrapper } from "@/components/shared/section-wrapper"
import { CtaBand } from "@/components/marketing/cta-band"
import { SimpleHero } from "@/components/marketing/simple-hero"
import { SectionHeader } from "@/components/marketing/section-header"
import { PricingGrid } from "@/components/marketing/pricing-grid"

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "Deplogram shared instance plans, priced in naira. Each plan is NairaClouds base price plus a NGN 1,000 setup uplift while we set everything up for you.",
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
        title="Simple monthly plans in naira"
        primary={{ label: "Choose a plan", href: "/signup" }}
        secondary={{ label: "Contact us", href: "/contact" }}
      />

      <SectionWrapper id="plans">
        <Container>
          <SectionHeader eyebrow="Pricing" title="Pick the resources you need." description="Straightforward monthly plans, priced in naira. One shared cluster for all your services; upgrade when you max out." align="center" className="mx-auto" />
          {plans ? (
            <PricingGrid plans={plans} />
          ) : (
            <div className="mt-12 mx-auto max-w-xl rounded-xl border border-border bg-card p-6 text-center text-sm text-text-muted">
              Live pricing is unreachable right now. Try again shortly.
            </div>
          )}
        </Container>
      </SectionWrapper>

      <SectionWrapper id="included">
        <Container>
          <SectionHeader title="Included in every plan" description="One shared cluster for all your services — no add-ons to unlock the basics. Upgrade when you max out." align="center" className="mx-auto" />
          <div className="mt-12 grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            {INCLUDED.map((it) => (
              <div key={it} className="bg-card p-6 text-[15px] text-text-secondary">
                {it}
              </div>
            ))}
          </div>
        </Container>
      </SectionWrapper>

      <CtaBand
        title="Ready to deploy?"
        description="Pick a plan, connect your repository, and get a live URL. We handle the setup — you ship the code."
      />
    </>
  )
}

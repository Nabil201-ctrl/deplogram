import type { Metadata } from "next"

import { siteConfig } from "@/lib/site"
import { socialImages } from "@/lib/metadata"
import { faq } from "@/content/faq"
import { homeCopy } from "@/content/home"
import { BentoShowcase } from "@/components/marketing/bento-showcase"
import { CtaBand } from "@/components/marketing/cta-band"
import { ShaderDivider } from "@/components/marketing/ember-shader"
import { Faq } from "@/components/marketing/faq"
import { Hero } from "@/components/marketing/hero"
import { JsonLd } from "@/components/marketing/json-ld"
import { ShipShowcase } from "@/components/marketing/ship-showcase"
import { SuiteShowcase } from "@/components/marketing/ship-and-tools-showcase"
import { DeploymentIntro } from "@/components/marketing/deployment-intro"
import { TrustStrip } from "@/components/marketing/trust-strip"

const homeTitle = `${siteConfig.name} — Deploy production apps on one lightweight developer cloud`

export const metadata: Metadata = {
  title: { absolute: homeTitle },
  description: siteConfig.description,
  alternates: { canonical: "/" },
  openGraph: { title: homeTitle, description: siteConfig.description, url: "/", siteName: siteConfig.name, images: socialImages.openGraph },
  twitter: { card: "summary_large_image", title: homeTitle, description: siteConfig.description, images: socialImages.twitter },
}

export default function HomePage() {
  const c = homeCopy
  return (
    <>
      <JsonLd faq={faq} />

      <Hero {...c.hero} />

      <TrustStrip />

      <DeploymentIntro />

      <BentoShowcase />

      <ShipShowcase />

      <ShaderDivider />

      <SuiteShowcase />

      <Faq {...c.faq} items={faq} />

      <CtaBand {...c.cta} />
    </>
  )
}

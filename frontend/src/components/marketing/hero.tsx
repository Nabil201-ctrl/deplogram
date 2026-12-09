import type * as React from "react"
import Link from "next/link"

import { Container } from "@/components/shared/container"
import { FadeInUp } from "@/components/shared/motion/fade-in-up"
import { TextReveal } from "@/components/shared/motion/text-reveal"
import { EmberShader } from "@/components/marketing/ember-shader"
import { JoinSpace } from "@/components/marketing/join-space"

type HeroProps = {
  headline: string
  description: string
  primaryCta?: string
  secondaryCta?: string
  visual?: React.ReactNode
}

/**
 * Clean, distraction-free launch hero modeled on 21st.dev:
 * zero announcement pills or checklist rows — just the sweeping ember WebGL silk,
 * bold tight display headline, one crisp line of copy, two sharp buttons, and the live product stage.
 */
export function Hero({
  headline,
  description,
  primaryCta = "Start deploying",
  secondaryCta = "Explore Deploy",
  visual,
}: HeroProps) {
  return (
    <section data-hero className="relative -mt-14 overflow-hidden">
      {/* Live WebGL Silk Shader sweeping behind the navbar and hero */}
      <EmberShader speed={0.82} fade="bottom" className="absolute inset-x-0 top-0 h-[54rem] opacity-90 sm:h-[62rem]" />

      {/* Center radial vignette keeps the display typography razor-sharp over the silk */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[36rem]"
        style={{
          background:
            "radial-gradient(58% 65% at 50% 34%, color-mix(in oklab, var(--background) 58%, transparent) 0%, transparent 100%)",
        }}
      />

      <Container className="relative flex flex-col items-center pt-28 pb-10 text-center sm:pt-36">
        <TextReveal
          as="h1"
          text={headline.replace(/\*/g, "")}
          delay={0.05}
          immediate
          className="max-w-4xl font-heading text-[clamp(2.5rem,5.6vw,5.25rem)] leading-[1.0] font-semibold tracking-[-0.045em] text-balance"
        />

        <FadeInUp delay={0.22}>
          <p className="mx-auto mt-5 max-w-xl font-sans text-base tracking-tight text-pretty text-foreground/75 sm:text-[1.0625rem]">
            {description}
          </p>
        </FadeInUp>

        <FadeInUp delay={0.32} className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
          <JoinSpace
            label={primaryCta}
            size="sm"
            className="group px-4 text-[0.8125rem]"
          />
          <Link
            href="/deploy"
            className="inline-flex h-8 items-center justify-center rounded-full border border-foreground/[0.1] bg-foreground/[0.08] px-4 font-heading text-[0.8125rem] font-medium tracking-tight text-foreground backdrop-blur-md transition-colors hover:bg-foreground/[0.14]"
          >
            {secondaryCta}
          </Link>
        </FadeInUp>

        {visual && (
          <FadeInUp delay={0.42} distance={28} className="mt-14 w-full sm:mt-16">
            {visual}
          </FadeInUp>
        )}
      </Container>
    </section>
  )
}

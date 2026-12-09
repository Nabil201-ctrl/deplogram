import Link from "next/link"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { Container } from "@/components/shared/container"
import { FadeInUp } from "@/components/shared/motion/fade-in-up"
import { SectionWrapper } from "@/components/shared/section-wrapper"
import { EmberShader } from "@/components/marketing/ember-shader"
import { JoinSpace } from "@/components/marketing/join-space"

type CtaBandProps = {
  title: string
  description: string
  primary?: string
  secondary?: string
  secondaryHref?: string
}

/** Closing call to action on marketing pages: live Deplogram ember WebGL shader card with launch CTAs. */
export function CtaBand({
  title,
  description,
  primary = "Start deploying",
  secondary = "Explore Deploy",
  secondaryHref = "/deploy",
}: CtaBandProps) {
  return (
    <SectionWrapper>
      <Container>
        <FadeInUp>
          <div className="mkt-card relative overflow-hidden rounded-2xl px-6 py-20 text-center font-heading sm:py-24">
            <EmberShader speed={0.72} fade="none" className="absolute inset-0 opacity-95" />
            <div aria-hidden className="pointer-events-none absolute inset-0 bg-background/30" />

            <div className="relative z-10 mx-auto flex max-w-3xl flex-col items-center">
              <h2 className="text-title font-medium tracking-tight text-balance">{title}</h2>
              <p className="mt-4 max-w-2xl font-sans text-lead tracking-tight text-pretty text-foreground/80">{description}</p>
              <div className="mt-8 flex flex-wrap items-center justify-center gap-2.5">
                <JoinSpace label={primary} size="sm" className="group px-4 text-[0.8125rem]" />
                <Link
                  href={secondaryHref}
                  className={cn(
                    buttonVariants({ variant: "outline", size: "sm" }),
                    "bg-card/70 px-4 text-[0.8125rem] backdrop-blur-md",
                  )}
                >
                  {secondary}
                </Link>
              </div>
            </div>
          </div>
        </FadeInUp>
      </Container>
    </SectionWrapper>
  )
}

import Link from "next/link"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { FadeInUp } from "@/components/shared/motion/fade-in-up"
import { TextReveal } from "@/components/shared/motion/text-reveal"
import { EmberShader } from "@/components/marketing/ember-shader"

type HeroAction = { label: string; href?: string; onClick?: () => void }

type SimpleHeroProps = {
  /** Headline; `*highlight*` markers are ignored here — this hero stays plain. */
  title: string
  primary: HeroAction
  secondary?: HeroAction
}

/** Subpage opener backed by the Deplogram ember silk shader, one headline and two pill buttons. */
export function SimpleHero({ title, primary, secondary }: SimpleHeroProps) {
  return (
    <header className="relative -mt-14 overflow-hidden pt-36 pb-20 sm:pt-44 sm:pb-28">
      <EmberShader speed={0.7} fade="bottom" className="absolute inset-0 opacity-75" />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-linear-to-b from-background/70 via-background/25 to-transparent"
      />
      <Container className="relative flex flex-col items-center text-center">
        <TextReveal
          as="h1"
          immediate
          text={title.replaceAll("*", "")}
          className="max-w-4xl font-heading text-display font-medium text-balance"
        />
        <FadeInUp delay={0.28} className="mt-8 flex flex-wrap items-center justify-center gap-2.5">
          {primary.href ? (
            <Link
              href={primary.href}
              className={cn(buttonVariants({ variant: "default", size: "sm" }), "group px-4 text-[0.8125rem]")}
            >
              {primary.label}
              <Icon
                name="arrow-up-right"
                className="transition-transform duration-300 ease-out-expo group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              />
            </Link>
          ) : (
            <button
              type="button"
              onClick={primary.onClick}
              className={cn(buttonVariants({ variant: "default", size: "sm" }), "group px-4 text-[0.8125rem]")}
            >
              {primary.label}
              <Icon
                name="arrow-up-right"
                className="transition-transform duration-300 ease-out-expo group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              />
            </button>
          )}
          {secondary && secondary.href && (
            <Link
              href={secondary.href}
              className={cn(
                buttonVariants({ variant: "outline", size: "sm" }),
                "bg-card/65 px-4 text-[0.8125rem] backdrop-blur-md",
              )}
            >
              {secondary.label}
            </Link>
          )}
        </FadeInUp>
      </Container>
    </header>
  )
}

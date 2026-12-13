import Link from "next/link"

import { buttonVariants } from "@/components/ui/button"
import { Container } from "@/components/shared/container"
import { JoinSpace } from "@/components/marketing/join-space"

type CtaBandProps = {
  title: string
  description: string
  primary?: string
  secondary?: string
  secondaryHref?: string
}

export function CtaBand({
  title,
  description,
  primary = "Start deploying",
  secondary = "Explore Deploy",
  secondaryHref = "/deploy",
}: CtaBandProps) {
  return (
    <section data-closing-cta className="relative mt-16 border-t border-border/70 sm:mt-24">
      <Container>
        <div className="flex flex-col gap-7 py-12 lg:flex-row lg:items-center lg:justify-between lg:py-16">
          <div className="max-w-xl">
            <h2 className="font-heading text-[clamp(2rem,3.5vw,3rem)] leading-[1.08] tracking-[-.05em] text-balance">{title}</h2>
            <p className="mt-3 text-pretty text-muted-foreground">{description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <JoinSpace label={primary} size="lg" className="group px-4" />
            <Link href={secondaryHref} className={buttonVariants({ variant: "secondary", size: "lg", className: "px-4" })}>
              {secondary}
            </Link>
          </div>
        </div>
      </Container>
    </section>
  )
}

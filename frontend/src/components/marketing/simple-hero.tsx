import type { ReactNode } from "react"
import Link from "next/link"

import { AccentText } from "@/components/shared/accent-text"
import { Container } from "@/components/shared/container"
import { buttonVariants } from "@/components/ui/button"
import { DeploymentWave } from "./deployment-wave"
import { PixelSymbol, type SymbolId } from "./pixel-symbol"
import styles from "./page-hero.module.css"

type HeroAction = { label: string; href: string }

type SimpleHeroProps = {
  symbol: SymbolId
  title: string
  description?: string
  primary?: HeroAction
  secondary?: HeroAction
  eyebrow?: string
  children?: ReactNode
}

export function SimpleHero({ symbol, title, description, primary, secondary, eyebrow, children }: SimpleHeroProps) {
  return (
    <header className="relative border-b border-border/70">
      <Container>
        <div className={styles.layout}>
          <div className={styles.copy}>
            {eyebrow && <p className="mb-4 text-sm text-muted-foreground">{eyebrow}</p>}
            <h1><AccentText text={title} /></h1>
            {description && <p className="mt-5 max-w-lg text-pretty text-muted-foreground sm:text-lg">{description}</p>}
            {primary && (
              <div className="mt-8 flex flex-wrap gap-2">
                <Link href={primary.href} className={buttonVariants({ variant: "inverted", size: "lg", className: "px-4" })}>
                  {primary.label}
                </Link>
                {secondary && (
                  <Link href={secondary.href} className={buttonVariants({ variant: "secondary", size: "lg", className: "px-4" })}>
                    {secondary.label}
                  </Link>
                )}
              </div>
            )}
            {children && <div className="mt-6">{children}</div>}
          </div>
          <div className={styles.art} aria-hidden="true">
            <PixelSymbol id={symbol} />
            <DeploymentWave />
          </div>
        </div>
      </Container>
    </header>
  )
}

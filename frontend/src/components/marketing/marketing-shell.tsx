import * as React from "react"

import { DeploymentGrid } from "@/components/marketing/deployment-grid"
import { Footer } from "@/components/marketing/footer"
import { Navbar } from "@/components/marketing/navbar"
import { StickyCta } from "@/components/marketing/sticky-cta"
import { GlobalBottomBlur } from "@/components/shared/global-bottom-blur"

/** Navbar + main + footer. Used by the (base) layout and by the root not-found / error pages. */
export function MarketingShell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <a
        href="#main"
        className="sr-only z-50 rounded-full bg-brand px-4 py-2 text-sm text-brand-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <Navbar />
      <main id="main" data-marketing className="relative flex flex-1 flex-col">
        <DeploymentGrid variant="margins" />
        {children}
      </main>
      <Footer />
      <GlobalBottomBlur />
      <StickyCta />
    </>
  )
}

import type { ReactNode } from "react"
import { GoogleIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import Link from "next/link"

import { siteConfig } from "@/lib/site"
import { Logo } from "@/components/shared/logo"
import { Icon } from "@/components/shared/icon"
import { VoxelField } from "@/components/marketing/voxel-field"

export function GoogleMark() {
  return <HugeiconsIcon icon={GoogleIcon} size={17} aria-hidden />
}

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-dvh grid-cols-1 bg-background lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <section className="flex min-w-0 flex-col px-5 py-5 sm:px-10 sm:py-6">
        <header className="flex items-center justify-between gap-4">
          <Logo />
          <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground">
            Back to site <Icon name="arrow-up-right" size="xs" />
          </Link>
        </header>
        <div className="mx-auto grid w-full max-w-sm flex-1 grid-cols-1 content-center gap-7 py-12 [overflow-wrap:anywhere]">
          {children}
        </div>
        <footer className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>© {new Date().getFullYear()} {siteConfig.operator}</span>
          <Link href="/legal/terms" className="hover:text-foreground">Terms</Link>
          <Link href="/legal/privacy" className="hover:text-foreground">Privacy</Link>
        </footer>
      </section>
      <aside aria-hidden className="workspace-grid relative m-3 hidden min-w-0 items-end overflow-hidden rounded-2xl border border-border/70 bg-card p-12 lg:grid xl:p-16">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_85%_26%,var(--brand),transparent_63%)] opacity-15 dark:opacity-45" />
        <div className="absolute inset-0 isolate [&>canvas]:top-[40%]! [&>canvas]:left-1/2! [&>canvas]:w-[155%]!">
          <VoxelField variant="wave" />
        </div>
        <div className="relative grid gap-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Icon name="git-branch" size="sm" className="text-brand-ink" /> Deplogram
          </div>
          <p className="text-[clamp(2.25rem,3.9vw,4.5rem)] leading-[1.04] font-medium tracking-[-0.055em]">
            From your first push<br />to production<span className="text-brand">.</span>
          </p>
        </div>
      </aside>
    </main>
  )
}

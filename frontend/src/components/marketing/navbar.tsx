"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { motion } from "motion/react"

import { SPRING } from "@/lib/motion"
import { mainNav, productMenu } from "@/content/nav"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
} from "@/components/ui/navigation-menu"
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { Logo } from "@/components/shared/logo"
import { ThemeToggle } from "@/components/shared/theme-toggle"
import { JoinSpace } from "@/components/marketing/join-space"

function isActive(pathname: string, href: string) {
  if (href.includes("#")) return false
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`)
}

/**
 * 7-layer stepped progressive blur pinned behind the 56px navbar (92px total height),
 * matching 21st.dev's seamless glass header: strongest blur at the top edge tapering smoothly
 * to 0.5px below the navbar bottom, with a soft background scrim and zero hard border seam.
 */
const BLUR_BANDS = [
  { blur: 28, mask: "linear-gradient(to bottom, #000 0% 12.5%, transparent 25%)" },
  { blur: 16, mask: "linear-gradient(to bottom, transparent 0%, #000 12.5% 25%, transparent 37.5%)" },
  { blur: 8, mask: "linear-gradient(to bottom, transparent 12.5%, #000 25% 37.5%, transparent 50%)" },
  { blur: 4, mask: "linear-gradient(to bottom, transparent 25%, #000 37.5% 50%, transparent 62.5%)" },
  { blur: 2, mask: "linear-gradient(to bottom, transparent 37.5%, #000 50% 62.5%, transparent 75%)" },
  { blur: 1, mask: "linear-gradient(to bottom, transparent 50%, #000 62.5% 75%, transparent 87.5%)" },
  { blur: 0.5, mask: "linear-gradient(to bottom, transparent 62.5%, #000 75% 87.5%, transparent 100%)" },
] as const

function NavbarGlassBackdrop() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[92px] print:hidden">
      {BLUR_BANDS.map((band) => (
        <span
          key={band.blur}
          className="absolute inset-0"
          style={
            {
              backdropFilter: `blur(${band.blur}px)`,
              WebkitBackdropFilter: `blur(${band.blur}px)`,
              maskImage: band.mask,
              WebkitMaskImage: band.mask,
            } as React.CSSProperties
          }
        />
      ))}
      <span
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(to bottom, color-mix(in oklab, var(--background) 88%, transparent) 0px, color-mix(in oklab, var(--background) 76%, transparent) 56px, color-mix(in oklab, var(--background) 28%, transparent) 74px, transparent 100%)",
        }}
      />
    </div>
  )
}

/**
 * Full-bleed 56px navbar modeled directly on 21st.dev: transparent bar over a seamless 92px
 * progressive blur extending below the navbar bottom, aligned to the 1152px container.
 */
export function Navbar() {
  const pathname = usePathname()
  const [mobileOpen, setMobileOpen] = React.useState(false)

  return (
    <header className="sticky top-0 z-50 h-14 font-heading">
      <NavbarGlassBackdrop />

      <Container className="flex h-14 items-center gap-6">
        <Logo />

        <NavigationMenu className="hidden md:flex" aria-label="Main">
          <NavigationMenuList className="gap-0.5">
            <NavigationMenuItem>
              <NavigationMenuTrigger className="h-9 rounded-[8px] bg-transparent px-3 text-[0.8125rem] font-medium text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground data-popup-open:bg-foreground/[0.06] data-popup-open:text-foreground">
                Product
              </NavigationMenuTrigger>
              <NavigationMenuContent>
                <ul className="grid w-136 gap-1 p-1 sm:grid-cols-2">
                  {productMenu.map((item) => (
                    <li key={item.href}>
                      <NavigationMenuLink
                        render={<Link href={item.href} />}
                        className="flex items-start gap-3 rounded-lg p-3"
                      >
                        {item.icon && (
                          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg elevation-control text-brand-ink">
                            <Icon name={item.icon} />
                          </span>
                        )}
                        <span className="grid gap-0.5">
                          <span className="font-medium text-foreground">{item.label}</span>
                          <span className="text-xs leading-snug text-muted-foreground">{item.description}</span>
                        </span>
                      </NavigationMenuLink>
                    </li>
                  ))}
                </ul>
              </NavigationMenuContent>
            </NavigationMenuItem>

            {mainNav.map((item) => {
              const active = isActive(pathname, item.href)
              return (
                <NavigationMenuItem key={item.href}>
                  <NavigationMenuLink
                    render={<Link href={item.href} />}
                    active={active}
                    aria-current={active ? "page" : undefined}
                    className="relative flex h-9 items-center rounded-[8px] px-3 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus:bg-transparent aria-[current=page]:text-foreground data-[active=true]:bg-transparent"
                  >
                    {item.label}
                    {active && (
                      <motion.span
                        layoutId="nav-underline"
                        className="absolute inset-x-3 bottom-1 h-px bg-brand-ink"
                        transition={SPRING.snappy}
                      />
                    )}
                  </NavigationMenuLink>
                </NavigationMenuItem>
              )
            })}
          </NavigationMenuList>
        </NavigationMenu>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <ThemeToggle />
          <Link
            href="/signin"
            className="hidden h-8 items-center rounded-full px-3 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground lg:inline-flex"
          >
            Log in
          </Link>
          <JoinSpace size="sm" className="group hidden px-3.5 text-[0.8125rem] sm:inline-flex" />

          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetTrigger
              render={<Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Open menu" />}
            >
              <Icon name="menu" />
            </SheetTrigger>
            <SheetContent side="right" className="w-full max-w-sm elevation-floating" data-lenis-prevent>
              <SheetHeader>
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                <Logo />
              </SheetHeader>
              <nav aria-label="Mobile" className="flex flex-col gap-6 overflow-y-auto px-4 pb-6">
                <div className="grid gap-1">
                  <p className="px-3 pb-1 font-mono text-xs tracking-eyebrow text-muted-foreground uppercase">Product</p>
                  {productMenu.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm hover:bg-muted"
                    >
                      {item.icon && <Icon name={item.icon} className="text-brand-ink" />}
                      {item.label}
                    </Link>
                  ))}
                </div>
                <div className="grid gap-1 border-t border-border/70 pt-4">
                  {mainNav.map((item) => {
                    const active = isActive(pathname, item.href)
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        onClick={() => setMobileOpen(false)}
                        className="rounded-lg px-3 py-2.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=page]:text-foreground aria-[current=page]:underline aria-[current=page]:decoration-brand-ink aria-[current=page]:underline-offset-4"
                      >
                        {item.label}
                      </Link>
                    )
                  })}
                </div>
                <div className="mt-auto grid gap-2">
                  <JoinSpace size="sm" className="group w-full text-[0.8125rem]" />
                  <Link
                    href="/signin"
                    onClick={() => setMobileOpen(false)}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    Log in
                  </Link>
                </div>
              </nav>
            </SheetContent>
          </Sheet>
        </div>
      </Container>
    </header>
  )
}

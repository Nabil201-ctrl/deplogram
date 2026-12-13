"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { motion } from "motion/react"

import { siteConfig } from "@/lib/site"
import { SPRING } from "@/lib/motion"
import { featuredWorkflow, mainNav, productMenu } from "@/content/nav"
import { Button } from "@/components/ui/button"
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
} from "@/components/ui/navigation-menu"
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { Logo } from "@/components/shared/logo"
import { ThemeToggle } from "@/components/shared/theme-toggle"
import { DeploymentWave } from "./deployment-wave"
import { JoinSpace } from "@/components/marketing/join-space"

function WorkflowPreview() {
  return (
    <>
      <span className="font-mono text-[0.6875rem] tracking-widest text-brand-ink uppercase">Featured</span>
      <span className="flex items-center gap-2 text-base leading-tight tracking-tight lg:text-xl">
        {featuredWorkflow.label}
        <Icon name="arrow-right" className="size-4 shrink-0 text-brand-ink transition-transform motion-safe:group-hover:translate-x-1" />
      </span>
      <DeploymentWave />
    </>
  )
}

const previewClass = "group relative flex flex-col items-start gap-3 overflow-hidden bg-linear-to-b from-transparent to-brand/10 p-3 hover:to-brand/20 focus-visible:underline md:px-4 md:py-7 lg:px-7"
const groupTitle = "mb-3 font-mono text-[0.6875rem] tracking-widest text-muted-foreground uppercase"
const linkClass = "flex min-h-11 items-center gap-2.5 text-base tracking-tight transition-colors hover:text-brand-ink focus-visible:text-brand-ink focus-visible:underline aria-[current=page]:text-brand-ink"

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

export function Navbar() {
  const pathname = usePathname()
  const header = React.useRef<HTMLElement>(null)
  const [mobileOpen, setMobileOpen] = React.useState(false)

  React.useEffect(() => {
    if (!mobileOpen) return
    const desktop = window.matchMedia("(min-width: 48rem)")
    const close = () => setMobileOpen(false)
    desktop.addEventListener("change", close)
    return () => desktop.removeEventListener("change", close)
  }, [mobileOpen])

  return (
    <header ref={header} className="sticky top-0 z-50 h-14 font-heading has-[[aria-expanded=true]]:bg-background">
      <NavbarGlassBackdrop />

      <Container className="flex h-14 items-center md:grid md:grid-cols-[1fr_auto_1fr]">
        <Logo className="justify-self-start" />

        <NavigationMenu panelAnchor={header} className="hidden md:flex" aria-label="Main">
          <NavigationMenuList className="gap-0.5">
            <NavigationMenuItem>
              <NavigationMenuTrigger className="h-9 rounded-[8px] bg-transparent px-1.5 min-[900px]:px-3 text-[0.8125rem] font-medium text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground data-popup-open:bg-foreground/[0.06] data-popup-open:text-foreground">
                Products
              </NavigationMenuTrigger>
              <NavigationMenuContent className="p-0 pr-0">
                <div data-lenis-prevent className="w-(--anchor-width) max-h-[calc(100svh-3.5rem)] overflow-y-auto">
                  <Container>
                    <div className="grid grid-cols-3 divide-x divide-border border-x border-t border-border">
                      {productMenu.map(({ title, links }) => (
                        <div key={title} className="px-4 py-7 lg:px-7">
                          <p className={groupTitle}>{title}</p>
                          <ul aria-label={title}>
                            {links.map((item) => (
                              <li key={item.href}>
                                <NavigationMenuLink
                                  render={<Link href={item.href} />}
                                  aria-current={pathname === item.href ? "page" : undefined}
                                  className={`${linkClass} group p-0 hover:bg-transparent focus:bg-transparent lg:text-lg`}
                                >
                                  {item.icon && <Icon name={item.icon} className="size-4 text-muted-foreground group-hover:text-brand-ink group-focus-visible:text-brand-ink" />}
                                  {item.label}
                                </NavigationMenuLink>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                      <NavigationMenuLink
                        render={<Link href={featuredWorkflow.href} />}
                        className={`${previewClass} hover:bg-transparent focus:bg-transparent in-data-[slot=navigation-menu-content]:rounded-none`}
                      >
                        <WorkflowPreview />
                      </NavigationMenuLink>
                    </div>
                  </Container>
                </div>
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
                    className="relative flex h-9 items-center rounded-[8px] px-1.5 min-[900px]:px-3 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus:bg-transparent aria-[current=page]:text-foreground data-[active=true]:bg-transparent"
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

        <div className="ml-auto flex items-center gap-1.5 md:gap-0 lg:gap-2">
          <ThemeToggle />
          <Link
            href="/signin"
            className="hidden h-8 items-center rounded-full px-1.5 min-[900px]:px-3 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground md:inline-flex"
          >
            Sign in
          </Link>
          <JoinSpace variant="inverted" size="sm" className="group hidden px-2 min-[900px]:px-3.5 text-[0.8125rem] sm:inline-flex" />

          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetTrigger
              render={<Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Open menu" />}
            >
              <Icon name="menu" />
            </SheetTrigger>
            <SheetContent
              side="top"
              showCloseButton={false}
              className="gap-0 bg-background font-heading text-foreground motion-reduce:transition-none data-[side=top]:h-dvh data-[side=top]:border-0"
              data-lenis-prevent
              onClick={(event) => {
                if (event.target instanceof Element && event.target.closest("a")) setMobileOpen(false)
              }}
            >
              <MobileNavigation pathname={pathname} />
            </SheetContent>
          </Sheet>
        </div>
      </Container>
    </header>
  )
}

function MobileNavigation({ pathname }: { pathname: string }) {
  const [products, setProducts] = React.useState(false)
  const scrollArea = React.useRef<HTMLDivElement>(null)
  const primary = "relative flex min-h-12 items-center justify-center text-[clamp(2rem,min(10.8vw,6.1dvh),3.5rem)] leading-tight font-medium tracking-[-0.05em] hover:text-brand-ink aria-[current=page]:text-brand-ink"

  return (
    <>
      <SheetHeader className="flex-row items-center justify-between px-(--site-gutter) py-2">
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <Logo />
        <SheetClose aria-label="Close menu" className="-mr-2 grid size-11 place-items-center rounded-full hover:bg-muted">
          <Icon name="x" className="size-8" />
        </SheetClose>
      </SheetHeader>
      <div ref={scrollArea} className="flex flex-1 flex-col overflow-y-auto overscroll-contain px-5 pb-[max(1rem,env(safe-area-inset-bottom))] text-center">
        <nav aria-label="Mobile" className="my-auto flex shrink-0 flex-col items-center gap-[clamp(0.25rem,1.3dvh,1rem)] py-3">
          <button
            type="button"
            aria-expanded={products}
            aria-controls="mobile-products"
            className={products ? "flex min-h-11 items-center gap-2 text-base text-muted-foreground" : primary}
            onClick={() => {
              scrollArea.current?.scrollTo(0, 0)
              setProducts(!products)
            }}
          >
            {products && <Icon name="arrow-left" className="size-5 text-brand-ink" />}
            {products ? "Back to menu" : "Products"}
            {!products && <Icon name="chevron-right" className="absolute left-full ml-2 size-5 text-brand-ink" />}
          </button>
          <div id="mobile-products" hidden={!products} className="space-y-5">
            {productMenu.map(({ title, links }) => (
              <div key={title}>
                <p className="mb-1 font-mono text-xs tracking-widest text-brand-ink uppercase">{title}</p>
                {links.map(item => (
                  <Link key={item.href} href={item.href} aria-current={pathname === item.href ? "page" : undefined}
                    className="flex min-h-11 items-center justify-center text-[1.75rem] tracking-tight hover:text-brand-ink aria-[current=page]:text-brand-ink">
                    {item.label}
                  </Link>
                ))}
              </div>
            ))}
            <Link href={featuredWorkflow.href} className="inline-flex min-h-11 items-center gap-2 text-base">
              {featuredWorkflow.label} <Icon name="arrow-right" className="text-brand-ink" />
            </Link>
          </div>
          {!products && mainNav.map(item => (
            <Link key={item.href} href={item.href} aria-current={isActive(pathname, item.href) ? "page" : undefined} className={primary}>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="flex shrink-0 items-center justify-center gap-6 py-4">
          <Link href="/signin" className="inline-flex min-h-11 items-center text-base">Sign in</Link>
          <JoinSpace variant="inverted" className="group" />
        </div>
        <div className="flex shrink-0 flex-col items-center pt-[clamp(0.5rem,4dvh,3rem)]">
          <a href={`mailto:${siteConfig.emails.hello}`} className="inline-flex min-h-11 items-center gap-2 text-base underline decoration-muted-foreground underline-offset-4">
            <span className="size-2 rounded-full bg-brand" />
            {siteConfig.emails.hello}
          </a>
          <div className="flex gap-5 text-xs text-muted-foreground">
            <Link href="/legal/privacy" className="inline-flex min-h-11 items-center hover:text-foreground">Privacy policy</Link>
            <Link href="/legal/terms" className="inline-flex min-h-11 items-center hover:text-foreground">Terms of service</Link>
          </div>
        </div>
      </div>
    </>
  )
}

"use client"

import * as React from "react"
import { AnimatePresence, motion, useInView, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"
import { EASE_OUT } from "@/lib/motion"
import { siteConfig } from "@/lib/site"
import { apis } from "@/content/tools"
import { codepadSource, storageFiles } from "@/content/workspace"
import { Icon, type IconName } from "@/components/shared/icon"
import { DeployConsole } from "@/components/marketing/deploy-console"
import { ProductWindow, StateBadge } from "@/components/marketing/product-window"

type ShowcaseTab = "deploy" | "codepad" | "storage" | "apis"

const dockItems: readonly { id: ShowcaseTab; label: string; icon: IconName }[] = [
  { id: "deploy", label: "Deploy", icon: "rocket" },
  { id: "codepad", label: "CodePad", icon: "code" },
  { id: "storage", label: "Storage", icon: "database" },
  { id: "apis", label: "APIs", icon: "plug" },
]

const tokenTone: Record<string, string> = {
  kw: "text-brand-ink",
  str: "text-success",
  fn: "text-foreground",
  cm: "text-muted-foreground/70",
  plain: "text-foreground/85",
}

function CodePadPreview() {
  const reduceMotion = useReducedMotion()
  const [step, setStep] = React.useState(0)

  React.useEffect(() => {
    if (reduceMotion) return
    const id = window.setInterval(() => setStep((s) => (s + 1) % 3), 2400)
    return () => window.clearInterval(id)
  }, [reduceMotion])

  const status = step === 0 ? "Edited server.ts" : step === 1 ? "Running · :8080" : `Deployed · orders-api.${siteConfig.deployDomain}`

  return (
    <ProductWindow
      title="galley / codepad / orders-api"
      actions={<StateBadge state={step === 2 ? "RUNNING" : step === 1 ? "DEPLOYING" : "BUILT"} />}
      bodyClassName="grid md:grid-cols-[12rem_1fr]"
    >
      <aside className="hidden flex-col gap-1 border-r border-border/70 bg-background/40 p-3 font-mono text-xs md:flex">
        <span className="px-2 pb-1 text-[0.6875rem] text-muted-foreground uppercase">Explorer</span>
        {["src/server.ts", "src/routes.ts", "package.json", ".env"].map((file, i) => (
          <span
            key={file}
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-1.5",
              i === 0 ? "bg-muted text-foreground" : "text-muted-foreground",
            )}
          >
            <Icon name="file-code" size="xs" />
            <span className="truncate">{file}</span>
          </span>
        ))}
      </aside>
      <div className="flex flex-col">
        <div className="flex items-center justify-between border-b border-border/70 px-4 py-2.5 text-xs">
          <span className="font-mono text-foreground">src/server.ts</span>
          <div className="flex items-center gap-1.5">
            {["Run", "Preview", "Deploy"].map((action) => (
              <span
                key={action}
                className={cn(
                  "rounded-full px-2.5 py-0.5 font-mono text-[0.6875rem] transition-colors",
                  action === "Deploy"
                    ? "metal-brand text-brand-foreground"
                    : "border border-border/70 bg-muted/60 text-muted-foreground",
                )}
              >
                {action}
              </span>
            ))}
          </div>
        </div>
        <div className="grid gap-1 px-4 py-4 font-mono text-xs leading-relaxed">
          {codepadSource.map((line, row) => (
            <div key={row} className="flex gap-4">
              <span className="w-4 shrink-0 text-right text-muted-foreground/40 select-none tabular-nums">{row + 1}</span>
              <span className="min-w-0 truncate">
                {line.length === 0 ? "\u00A0" : line.map(([t, kind], k) => <span key={k} className={tokenTone[kind]}>{t}</span>)}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-auto flex items-center justify-between border-t border-border/70 bg-background/50 px-4 py-2.5 font-mono text-xs">
          <span className="flex items-center gap-2 text-muted-foreground">
            <span className={cn("size-1.5 rounded-full", step === 2 ? "bg-success" : "bg-brand animate-pulse-dot")} />
            {status}
          </span>
          <span className="text-success">200 OK · 14ms</span>
        </div>
      </div>
    </ProductWindow>
  )
}

function StoragePreview() {
  const reduceMotion = useReducedMotion()
  const [progress, setProgress] = React.useState(72)

  React.useEffect(() => {
    if (reduceMotion) return
    const id = window.setInterval(() => setProgress((p) => (p >= 100 ? 28 : p + 18)), 900)
    return () => window.clearInterval(id)
  }, [reduceMotion])

  return (
    <ProductWindow
      title="galley / storage / workspace-drive"
      actions={<span className="font-mono text-[0.6875rem] text-muted-foreground tabular-nums">1.8 GB / 10 GB</span>}
    >
      <div className="grid gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-background/50 px-4 py-3">
          <div className="flex items-center gap-2.5 text-xs">
            <span className="flex size-8 items-center justify-center rounded-lg bg-brand/15 text-brand-ink">
              <Icon name="upload" size="xs" />
            </span>
            <div className="grid gap-0.5">
              <span className="font-mono text-foreground">release-bundle.webp</span>
              <span className="text-muted-foreground">{progress >= 100 ? "Uploaded · CDN ready" : `Uploading… ${Math.min(100, progress)}%`}</span>
            </div>
          </div>
          <div className="h-1.5 w-36 overflow-hidden rounded-full bg-muted">
            <motion.div
              className="h-full rounded-full bg-brand"
              animate={{ width: `${Math.min(100, progress)}%` }}
              transition={{ duration: 0.5, ease: EASE_OUT }}
            />
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-border/70 bg-background/40">
          {storageFiles.map((file) => (
            <div
              key={file.name}
              className="flex items-center gap-3 border-b border-border/50 px-4 py-2.5 text-xs last:border-b-0"
            >
              <Icon
                name={file.kind === "folder" ? "folder" : file.kind === "image" ? "image" : file.kind === "archive" ? "file-archive" : "file-text"}
                size="xs"
                className={file.kind === "folder" ? "text-brand-ink" : "text-muted-foreground"}
              />
              <span className="min-w-0 flex-1 truncate font-mono text-foreground">{file.name}</span>
              <span className="font-mono text-muted-foreground tabular-nums">{file.size}</span>
              <span className="hidden w-20 text-right text-muted-foreground sm:inline">{file.modified}</span>
            </div>
          ))}
        </div>
      </div>
    </ProductWindow>
  )
}

function ApisPreview() {
  const reduceMotion = useReducedMotion()
  const [index, setIndex] = React.useState(0)

  React.useEffect(() => {
    if (reduceMotion) return
    const id = window.setInterval(() => setIndex((i) => (i + 1) % apis.length), 2600)
    return () => window.clearInterval(id)
  }, [reduceMotion])

  const active = apis[index]

  return (
    <ProductWindow
      title="galley / apis / playground"
      actions={<span className="rounded-full bg-success/15 px-2 py-0.5 font-mono text-[0.625rem] text-success">200 OK · 38ms</span>}
      bodyClassName="grid md:grid-cols-[13rem_1fr]"
    >
      <div className="flex flex-row gap-1 overflow-x-auto border-b border-border/70 bg-background/40 p-2.5 md:flex-col md:border-r md:border-b-0">
        {apis.map((api, i) => (
          <button
            key={api.id}
            type="button"
            onClick={() => setIndex(i)}
            className={cn(
              "flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
              i === index ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon name={api.icon} size="xs" className={i === index ? "text-brand-ink" : undefined} />
            <span className="font-medium">{api.title}</span>
          </button>
        ))}
      </div>
      <div className="grid gap-3 p-4 font-mono text-xs sm:grid-cols-2 sm:p-5">
        <div className="grid content-start gap-2 rounded-xl border border-border/70 bg-background/50 p-3.5">
          <div className="flex items-center gap-2 text-[0.6875rem]">
            <span className="rounded bg-brand/15 px-1.5 py-0.5 text-brand-ink">{active.method}</span>
            <span className="truncate text-foreground">{active.endpoint}</span>
          </div>
          <pre className="overflow-x-auto text-[0.72rem] leading-relaxed text-muted-foreground">{active.request}</pre>
        </div>
        <div className="grid content-start gap-2 rounded-xl border border-border/70 bg-background/50 p-3.5">
          <div className="flex items-center justify-between text-[0.6875rem]">
            <span className="text-muted-foreground">Response</span>
            <span className="text-success">200 OK</span>
          </div>
          <pre className="overflow-x-auto text-[0.72rem] leading-relaxed text-foreground/90">{active.response}</pre>
        </div>
      </div>
    </ProductWindow>
  )
}

/**
 * Hero product stage inspired by the 21st.dev layered showcase: live animated product window
 * framed in glass with a 4-icon floating dock anchored at the bottom center.
 */
export function HeroShowcase({ className }: { className?: string }) {
  const [active, setActive] = React.useState<ShowcaseTab>("deploy")
  const ref = React.useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.2 })

  return (
    <div ref={ref} className={cn("relative mx-auto w-full pb-8 text-left", className)}>
      {/* Outer lifted bezel — concentric 20px outer / 8px inset / 12px inner */}
      <div className="mkt-card relative rounded-[20px] p-2">
        <div className="overflow-hidden rounded-[12px]">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={active}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.28, ease: EASE_OUT }}
            >
              {active === "deploy" && <DeployConsole />}
              {active === "codepad" && <CodePadPreview />}
              {active === "storage" && <StoragePreview />}
              {active === "apis" && <ApisPreview />}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {/* Floating 4-icon switcher dock anchored at the bottom center */}
      <div className="relative z-10 -mt-6 flex justify-center">
        <div
          role="tablist"
          aria-label="Preview Deplogram surfaces"
          className="mkt-tile inline-flex items-center gap-1 rounded-full p-1 backdrop-blur-xl"
        >
          {dockItems.map((item) => {
            const isSelected = active === item.id
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => setActive(item.id)}
                className={cn(
                  "relative flex h-8 items-center gap-2 rounded-full px-3.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                  isSelected ? "text-brand-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {isSelected && (
                  <motion.span
                    layoutId={inView ? "hero-dock-pill" : undefined}
                    className="metal-brand absolute inset-0 rounded-full"
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                  />
                )}
                <span className="relative z-10 flex items-center gap-1.5">
                  <Icon name={item.icon} size="xs" />
                  <span className="hidden sm:inline">{item.label}</span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

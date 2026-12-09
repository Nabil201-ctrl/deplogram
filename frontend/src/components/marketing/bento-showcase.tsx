"use client"

import * as React from "react"
import Link from "next/link"
import { motion, useInView, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"
import { EASE_OUT } from "@/lib/motion"
import { siteConfig } from "@/lib/site"
import { homeCopy } from "@/content/home"
import { runtimes } from "@/content/runtimes"
import { Container } from "@/components/shared/container"
import { Icon, type IconName } from "@/components/shared/icon"
import { StatusDot } from "@/components/shared/status-dot"
import { AccentText } from "@/components/shared/accent-text"
import { FadeInUp } from "@/components/shared/motion/fade-in-up"
import { SectionWrapper } from "@/components/shared/section-wrapper"

// ── 1. Animated Build Pipeline Visual ─────────────────────────────────────────────

const pipelineStages: readonly { label: string; state: string; icon: IconName }[] = [
  { label: "Git Push", state: "QUEUED", icon: "github" },
  { label: "Build", state: "BUILDING", icon: "hammer" },
  { label: "Deploy", state: "DEPLOYING", icon: "container" },
  { label: "Live", state: "RUNNING", icon: "zap" },
]

function PipelineVisual() {
  const ref = React.useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [active, setActive] = React.useState(3)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setActive((s) => (s + 1) % pipelineStages.length), 1600)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  return (
    <div ref={ref} className="mkt-stage relative flex h-60 flex-col justify-between overflow-hidden rounded-lg p-4 sm:p-5">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-45 mask-fade-edges" />

      <div className="relative flex items-center justify-between gap-2 font-mono text-[0.6875rem] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Icon name="git-branch" size="xs" className="text-brand-ink" />
          main · 8c41e0a
        </span>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[0.625rem]",
            active === 3 ? "border-success/40 bg-success/10 text-success" : "border-brand/40 bg-brand/10 text-brand-ink",
          )}
        >
          <StatusDot tone={active === 3 ? "success" : "progress"} motion={active === 3 ? "live" : "progress"} size="sm" />
          {pipelineStages[active].state}
        </span>
      </div>

      {/* Connected pipeline nodes */}
      <div className="relative my-auto grid grid-cols-4 gap-2 sm:gap-3">
        {/* Background track + animated progress fill */}
        <div aria-hidden className="pointer-events-none absolute top-1/2 right-8 left-8 h-px -translate-y-1/2 bg-border/80">
          <motion.div
            className="h-full bg-linear-to-r from-success via-brand to-brand"
            animate={{ width: `${(active / (pipelineStages.length - 1)) * 100}%` }}
            transition={{ duration: 0.5, ease: EASE_OUT }}
          />
        </div>

        {pipelineStages.map((stage, i) => {
          const done = i < active || (i === 3 && active === 3)
          const current = i === active && i < 3
          return (
            <div
              key={stage.label}
              className={cn(
                "mkt-tile relative flex flex-col items-center gap-2 rounded-lg px-2 py-3 text-center transition-colors duration-300",
                current
                  ? "border-brand/60 text-foreground"
                  : done
                    ? "border-success/40 text-foreground"
                    : "text-muted-foreground",
              )}
            >
              {current && <span aria-hidden className="beam-border" />}
              <span
                className={cn(
                  "flex size-8 items-center justify-center rounded-lg border transition-colors",
                  current
                    ? "border-brand/40 bg-brand/15 text-brand-ink"
                    : done
                      ? "border-success/30 bg-success/15 text-success"
                      : "border-border/60 bg-muted/60 text-muted-foreground",
                )}
              >
                <Icon name={done && i !== 3 ? "check" : stage.icon} size="xs" />
              </span>
              <span className="font-mono text-[0.65rem] leading-none">{stage.label}</span>
            </div>
          )
        })}
      </div>

      <div className="mkt-tile relative flex items-center justify-between gap-2 rounded-md px-3 py-2 font-mono text-[0.6875rem]">
        <span className="truncate text-foreground">
          https://orders-api.<span className="text-brand-ink">{siteConfig.deployDomain}</span>
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{active === 3 ? "36s" : `00:${String(active * 11 + 8).padStart(2, "0")}`}</span>
      </div>
    </div>
  )
}

// ── 2. Animated Live Traffic & Telemetry Visual ───────────────────────────────────

const barFrames: readonly (readonly number[])[] = [
  [36, 48, 42, 62, 55, 74, 68, 82, 71, 88, 79, 94],
  [42, 54, 48, 58, 69, 64, 78, 72, 86, 80, 92, 84],
  [38, 46, 56, 66, 60, 72, 84, 76, 82, 91, 85, 97],
  [44, 52, 49, 60, 74, 68, 75, 86, 79, 84, 90, 88],
]
const frameTotals = ["14,280", "14,512", "14,894", "14,638"]

function TelemetryVisual() {
  const ref = React.useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [frame, setFrame] = React.useState(0)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setFrame((f) => (f + 1) % barFrames.length), 1500)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  const bars = barFrames[frame]

  return (
    <div ref={ref} className="mkt-stage relative flex h-60 flex-col justify-between overflow-hidden rounded-lg p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="font-mono text-[0.6875rem] text-muted-foreground uppercase">Requests / min</span>
          <div className="mt-1 flex items-baseline gap-2.5">
            <span className="font-mono text-2xl font-medium tracking-tight text-foreground tabular-nums sm:text-3xl">
              {frameTotals[frame]}
            </span>
            <span className="rounded-full bg-success/15 px-2 py-0.5 font-mono text-[0.6875rem] text-success tabular-nums">
              +24.8%
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 font-mono text-[0.6875rem] text-muted-foreground">
          <span className="rounded-md border border-border/70 bg-card/80 px-2 py-1 tabular-nums">p95 38ms</span>
          <span className="hidden rounded-md border border-border/70 bg-card/80 px-2 py-1 text-success tabular-nums sm:inline">99.98%</span>
        </div>
      </div>

      {/* Animated bar chart */}
      <div aria-hidden className="mt-4 flex h-28 items-end gap-1.5 sm:gap-2">
        {bars.map((height, i) => {
          const isNewest = i === bars.length - 1
          return (
            <div key={i} className="flex h-full flex-1 items-end">
              <motion.span
                className={cn(
                  "block w-full rounded-t-[4px]",
                  isNewest
                    ? "bg-linear-to-t from-brand/60 to-brand"
                    : "bg-linear-to-t from-foreground/20 to-foreground/85",
                )}
                animate={{ height: `${height}%` }}
                transition={{ duration: 0.7, ease: EASE_OUT }}
              />
            </div>
          )
        })}
      </div>

      <div className="flex items-center justify-between pt-2 font-mono text-[0.65rem] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <StatusDot tone="success" motion="live" size="sm" />
          Live container metrics
        </span>
        <span className="tabular-nums">CPU 18% · RAM 142 MB</span>
      </div>
    </div>
  )
}

// ── 3. Zero-Config Runtime Scanner Visual ─────────────────────────────────────────

const detectedSamples = [
  { file: "next.config.ts", runtime: "Next.js", cmd: "npm run build → :3000" },
  { file: "go.mod", runtime: "Go", cmd: "go build -o app → :8080" },
  { file: "requirements.txt", runtime: "Python", cmd: "uvicorn main:app → :8000" },
  { file: "Dockerfile", runtime: "Docker", cmd: "docker build . → EXPOSE" },
] as const

function DetectionVisual() {
  const ref = React.useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [index, setIndex] = React.useState(0)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setIndex((i) => (i + 1) % detectedSamples.length), 2000)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  const current = detectedSamples[index]

  return (
    <div ref={ref} className="mkt-stage relative flex h-52 flex-col justify-between overflow-hidden rounded-lg p-4">
      <div className="relative grid gap-1.5 overflow-hidden rounded-lg border border-border/60 bg-card/70 p-2.5 font-mono text-xs">
        {/* Sweeping scanner highlight */}
        {!reduceMotion && inView && (
          <motion.div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 h-7 bg-linear-to-b from-transparent via-brand/15 to-transparent"
            animate={{ top: ["0%", "78%", "0%"] }}
            transition={{ duration: 3.6, repeat: Infinity, ease: "easeInOut" }}
          />
        )}
        {detectedSamples.map((sample, i) => {
          const hit = i === index
          return (
            <div
              key={sample.file}
              className={cn(
                "relative flex items-center justify-between rounded-md px-2 py-1 transition-colors",
                hit ? "bg-brand/15 text-foreground" : "text-muted-foreground",
              )}
            >
              <span className="inline-flex items-center gap-2 truncate">
                <Icon name="file-code" size="xs" className={hit ? "text-brand-ink" : undefined} />
                {sample.file}
              </span>
              {hit && <span className="shrink-0 text-[0.625rem] text-success">matched</span>}
            </div>
          )
        })}
      </div>

      <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/85 px-3 py-2 font-mono text-[0.6875rem]">
        <span className="font-medium text-brand-ink">{current.runtime}</span>
        <span className="truncate text-muted-foreground">{current.cmd}</span>
      </div>
    </div>
  )
}

// ── 4. Eight Runtimes Animated Matrix Visual ──────────────────────────────────────

function RuntimesMatrixVisual() {
  const ref = React.useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [active, setActive] = React.useState(1)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setActive((i) => (i + 1) % runtimes.length), 1400)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  const selected = runtimes[active]

  return (
    <div ref={ref} className="mkt-stage relative flex h-52 flex-col justify-between overflow-hidden rounded-lg p-4">
      <div className="grid grid-cols-4 gap-2">
        {runtimes.map((runtime, i) => {
          const isCurrent = i === active
          return (
            <button
              key={runtime.id}
              type="button"
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              aria-label={runtime.name}
              className={cn(
                "relative flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border transition-colors",
                isCurrent
                  ? "mkt-tile border-brand/60 text-brand-ink"
                  : "mkt-tile text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon name={runtime.icon} size="sm" />
              <span className="font-mono text-[0.55rem] leading-none">{runtime.name.split(" ")[0]}</span>
            </button>
          )
        })}
      </div>

      <div className="mkt-tile flex items-center justify-between gap-2 rounded-md px-3 py-1.5 font-mono text-[0.6875rem]">
        <span className="font-medium text-foreground">{selected.name}</span>
        <span className="truncate text-muted-foreground">{selected.buildCommand}</span>
      </div>
    </div>
  )
}

// ── 5. Edge Routing & Instant HTTPS Visual ────────────────────────────────────────

const edgeNodes = [
  { label: "LOS", x: 50, y: 84, ms: "18ms" },
  { label: "ACC", x: 24, y: 68, ms: "24ms" },
  { label: "NBO", x: 76, y: 68, ms: "31ms" },
  { label: "LON", x: 34, y: 18, ms: "34ms" },
  { label: "FRA", x: 66, y: 18, ms: "37ms" },
  { label: "NYC", x: 14, y: 38, ms: "68ms" },
] as const

function EdgeRoutingVisual() {
  const ref = React.useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [pulse, setPulse] = React.useState(0)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setPulse((p) => (p + 1) % edgeNodes.length), 1300)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  const activeNode = edgeNodes[pulse]

  return (
    <div ref={ref} className="mkt-stage relative flex h-52 flex-col justify-between overflow-hidden rounded-lg p-4">
      {/* Concentric orbital rings */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-55 mask-fade-edges" />
        <div
          aria-hidden
          className="pointer-events-none absolute size-36 rounded-full border border-border/60"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute size-24 rounded-full border border-brand/30"
        />
        {/* Pulsing center hub */}
        <div className="relative z-10 flex size-11 items-center justify-center rounded-full border border-brand/50 bg-brand/15 text-brand-ink">
          <Icon name="shield" size="sm" />
          {!reduceMotion && inView && (
            <motion.span
              aria-hidden
              className="absolute inset-0 rounded-full border border-brand/60"
              animate={{ scale: [1, 2.2], opacity: [0.65, 0] }}
              transition={{ duration: 2.2, repeat: Infinity, ease: EASE_OUT }}
            />
          )}
        </div>

        {/* City edge nodes */}
        {edgeNodes.map((node, i) => {
          const lit = i === pulse
          return (
            <span
              key={node.label}
              style={{ left: `${node.x}%`, top: `${node.y}%` }}
              className={cn(
                "absolute -translate-x-1/2 -translate-y-1/2 rounded-full border px-1.5 py-0.5 font-mono text-[0.5625rem] transition-all duration-300",
                lit
                  ? "z-10 scale-110 border-brand/70 bg-card text-brand-ink"
                  : "border-border/60 bg-card/75 text-muted-foreground",
              )}
            >
              {node.label}
            </span>
          )
        })}
      </div>

      <div className="relative flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/85 px-3 py-1.5 font-mono text-[0.6875rem]">
        <span className="inline-flex items-center gap-1.5 text-success">
          <Icon name="shield" size="xs" />
          TLS 1.3
        </span>
        <span className="text-muted-foreground tabular-nums">
          {activeNode.label} · {activeNode.ms}
        </span>
      </div>
    </div>
  )
}

// ── Bento Card Shell ──────────────────────────────────────────────────────────────

function BentoCard({
  title,
  description,
  meta,
  href,
  visual,
  className,
}: {
  title: string
  description: string
  meta: string
  href: string
  visual: React.ReactNode
  className?: string
}) {
  return (
    <Link
      href={href}
      className={cn(
        "mkt-card group flex flex-col gap-3.5 rounded-xl p-2.5 transition-colors hover:border-foreground/25",
        className,
      )}
    >
      {visual}
      <div className="flex items-start justify-between gap-3 px-1.5 pb-1">
        <div className="grid gap-1">
          <h3 className="font-heading text-base font-medium tracking-tight text-foreground">{title}</h3>
          <p className="font-sans text-xs leading-relaxed tracking-tight text-muted-foreground">{description}</p>
        </div>
        <span className="shrink-0 rounded-full border border-border/70 px-2.5 py-1 font-mono text-[0.625rem] text-muted-foreground transition-colors group-hover:border-foreground/25 group-hover:text-foreground">
          {meta}
        </span>
      </div>
    </Link>
  )
}

/**
 * Section 1: "More than deployment." — 2-over-3 animated visual bento grid.
 */
export function BentoShowcase() {
  const b = homeCopy.bento
  return (
    <SectionWrapper id="platform">
      <Container>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <FadeInUp className="grid max-w-2xl gap-3">
            <h2 className="font-heading text-heading font-medium tracking-tight text-balance">
              <AccentText text={b.title} />
            </h2>
            <p className="font-sans text-lead tracking-tight text-pretty text-muted-foreground">{b.description}</p>
          </FadeInUp>
          <FadeInUp delay={0.1}>
            <Link
              href={b.cta.href}
              className="group inline-flex h-8 items-center gap-1.5 rounded-full border border-border/70 bg-card px-4 font-heading text-[0.8125rem] font-medium tracking-tight text-foreground transition-colors hover:border-foreground/30"
            >
              {b.cta.label}
              <Icon name="arrow-right" size="xs" className="transition-transform duration-300 ease-out-expo group-hover:translate-x-0.5" />
            </Link>
          </FadeInUp>
        </div>

        {/* Top 2 wide cards */}
        <div className="mt-10 grid gap-4 lg:grid-cols-2">
          <FadeInUp>
            <BentoCard {...b.cards.pipeline} visual={<PipelineVisual />} />
          </FadeInUp>
          <FadeInUp delay={0.08}>
            <BentoCard {...b.cards.telemetry} visual={<TelemetryVisual />} />
          </FadeInUp>
        </div>

        {/* Bottom 3 cards */}
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <FadeInUp>
            <BentoCard {...b.cards.detect} visual={<DetectionVisual />} />
          </FadeInUp>
          <FadeInUp delay={0.08}>
            <BentoCard {...b.cards.runtimes} visual={<RuntimesMatrixVisual />} />
          </FadeInUp>
          <FadeInUp delay={0.16}>
            <BentoCard {...b.cards.routing} visual={<EdgeRoutingVisual />} />
          </FadeInUp>
        </div>
      </Container>
    </SectionWrapper>
  )
}

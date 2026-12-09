"use client"

import * as React from "react"
import Link from "next/link"
import { motion, useInView, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"
import { EASE_OUT } from "@/lib/motion"
import { siteConfig } from "@/lib/site"
import { homeCopy } from "@/content/home"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { StatusDot } from "@/components/shared/status-dot"
import { AccentText } from "@/components/shared/accent-text"
import { FadeInUp } from "@/components/shared/motion/fade-in-up"
import { SectionWrapper } from "@/components/shared/section-wrapper"

// ── Section 2A: Three Vivid Workflow Cards ────────────────────────────────────────

function GitWorkflowCard({ eyebrow, title, description, href }: { eyebrow: string; title: string; description: string; href: string }) {
  const ref = React.useRef<HTMLAnchorElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [step, setStep] = React.useState(0)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setStep((s) => (s + 1) % 3), 1900)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  return (
    <Link
      ref={ref}
      href={href}
      className="group relative flex min-h-[25rem] flex-col justify-between overflow-hidden rounded-2xl border border-white/10 p-6 text-white transition-transform duration-500 ease-out-expo hover:-translate-y-1"
      style={{
        background:
          "radial-gradient(120% 90% at 15% 0%, #ff734a 0%, #c84420 42%, #4a1508 82%, #180703 100%)",
      }}
    >
      {/* Floating interactive commit-to-live glass panel */}
      <div className="my-auto grid gap-2.5 rounded-2xl border border-white/15 bg-neutral-950/70 p-4 backdrop-blur-md">
        <div className="flex items-center justify-between font-mono text-[0.6875rem] text-white/70">
          <span className="inline-flex items-center gap-1.5">
            <Icon name="github" size="xs" />
            nairacloud/storefront
          </span>
          <span className="text-white/50">main</span>
        </div>
        <div className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 font-mono text-xs text-white">
          $ git push origin main
        </div>
        <motion.div
          key={step}
          initial={reduceMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: EASE_OUT }}
          className="flex items-center justify-between rounded-lg border border-white/10 bg-white/[0.06] px-3 py-2 font-mono text-[0.6875rem]"
        >
          <span className="inline-flex items-center gap-2 text-white">
            <StatusDot tone={step === 2 ? "success" : "progress"} motion={step === 2 ? "live" : "progress"} size="sm" />
            {step === 0 ? "BUILDING · 8c41e0a" : step === 1 ? "DEPLOYING · :3000" : `LIVE · storefront.${siteConfig.deployDomain}`}
          </span>
        </motion.div>
      </div>

      <div className="mt-6 grid gap-1.5">
        <span className="font-mono text-[0.6875rem] tracking-wider text-white/75 uppercase">{eyebrow}</span>
        <h3 className="font-heading text-xl font-medium tracking-tight text-white">{title}</h3>
        <p className="font-sans text-sm leading-relaxed tracking-tight text-white/75">{description}</p>
      </div>
    </Link>
  )
}

function CodePadWorkflowCard({ eyebrow, title, description, href }: { eyebrow: string; title: string; description: string; href: string }) {
  const ref = React.useRef<HTMLAnchorElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [line, setLine] = React.useState(0)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setLine((l) => (l + 1) % 3), 1700)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  const code = [
    'app.get("/health", () => "ok")',
    'app.post("/orders", createOrder)',
    'export default { port: 8080 }',
  ]

  return (
    <Link
      ref={ref}
      href={href}
      className="group relative flex min-h-[25rem] flex-col justify-between overflow-hidden rounded-2xl border border-white/10 p-6 text-white transition-transform duration-500 ease-out-expo hover:-translate-y-1"
      style={{
        background:
          "radial-gradient(110% 85% at 80% 10%, #ff5c35 0%, #632010 38%, #1d120e 74%, #0c0a09 100%)",
      }}
    >
      <div className="my-auto grid gap-3 rounded-2xl border border-white/15 bg-neutral-950/80 p-4 backdrop-blur-md">
        <div className="flex items-center justify-between font-mono text-[0.6875rem]">
          <span className="text-white/75">server.ts</span>
          <span className="metal-brand inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[0.625rem] font-medium text-brand-foreground">
            <Icon name="rocket" size="xs" />
            Deploy
          </span>
        </div>
        <div className="grid gap-1.5 font-mono text-[0.7rem]">
          {code.map((text, i) => (
            <div
              key={text}
              className={cn(
                "truncate rounded px-2 py-1 transition-colors",
                i === line ? "bg-brand/20 text-white" : "text-white/55",
              )}
            >
              {text}
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between border-t border-white/10 pt-2 font-mono text-[0.65rem] text-emerald-400">
          <span>▶ Running in CodePad</span>
          <span>200 OK · 11ms</span>
        </div>
      </div>

      <div className="mt-6 grid gap-1.5">
        <span className="font-mono text-[0.6875rem] tracking-wider text-white/75 uppercase">{eyebrow}</span>
        <h3 className="font-heading text-xl font-medium tracking-tight text-white">{title}</h3>
        <p className="font-sans text-sm leading-relaxed tracking-tight text-white/75">{description}</p>
      </div>
    </Link>
  )
}

function DockerWorkflowCard({ eyebrow, title, description, href }: { eyebrow: string; title: string; description: string; href: string }) {
  const ref = React.useRef<HTMLAnchorElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [layer, setLayer] = React.useState(3)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setLayer((l) => (l + 1) % 4), 1400)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  const steps = [
    "FROM node:22-alpine",
    "COPY package*.json ./",
    "RUN npm ci --omit=dev",
    "EXPOSE 8080 · HEALTHY",
  ]

  return (
    <Link
      ref={ref}
      href={href}
      className="group relative flex min-h-[25rem] flex-col justify-between overflow-hidden rounded-2xl border border-black/10 p-6 text-neutral-950 transition-transform duration-500 ease-out-expo hover:-translate-y-1"
      style={{
        background:
          "radial-gradient(120% 90% at 85% 5%, #ffd9cc 0%, #f5efeb 45%, #ebe7e4 100%)",
      }}
    >
      <div className="my-auto grid gap-1.5 rounded-2xl border border-black/10 bg-neutral-950 p-4 font-mono text-[0.7rem] text-white">
        <div className="mb-1 flex items-center justify-between text-[0.65rem] text-white/60">
          <span>Dockerfile</span>
          <span className="text-emerald-400">cached</span>
        </div>
        {steps.map((s, i) => (
          <div
            key={s}
            className={cn(
              "flex items-center gap-2 rounded px-2 py-1 transition-colors",
              i === layer ? "bg-brand/25 text-white" : i < layer ? "text-white/80" : "text-white/40",
            )}
          >
            <span className={cn("size-1.5 shrink-0 rounded-full", i <= layer ? "bg-emerald-400" : "bg-white/25")} />
            <span className="truncate">{s}</span>
          </div>
        ))}
      </div>

      <div className="mt-6 grid gap-1.5">
        <span className="font-mono text-[0.6875rem] tracking-wider text-neutral-600 uppercase">{eyebrow}</span>
        <h3 className="font-heading text-xl font-medium tracking-tight text-neutral-950">{title}</h3>
        <p className="font-sans text-sm leading-relaxed tracking-tight text-neutral-600">{description}</p>
      </div>
    </Link>
  )
}

// ── Section 2B: Two Wide Dark Interactive Cards ───────────────────────────────────

function SecretsApiVisual() {
  const ref = React.useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [tab, setTab] = React.useState<"env" | "api">("env")

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const id = window.setInterval(() => setTab((t) => (t === "env" ? "api" : "env")), 3600)
    return () => window.clearInterval(id)
  }, [reduceMotion, inView])

  return (
    <div ref={ref} className="mkt-stage flex h-64 flex-col justify-between rounded-lg p-4 font-mono text-xs">
      <div className="flex items-center justify-between">
        <div className="inline-flex gap-1 rounded-lg border border-border/60 bg-card p-0.5 text-[0.6875rem]">
          <button
            type="button"
            onClick={() => setTab("env")}
            className={cn("rounded-md px-2.5 py-1 transition-colors", tab === "env" ? "bg-muted text-foreground" : "text-muted-foreground")}
          >
            .env secrets
          </button>
          <button
            type="button"
            onClick={() => setTab("api")}
            className={cn("rounded-md px-2.5 py-1 transition-colors", tab === "api" ? "bg-muted text-foreground" : "text-muted-foreground")}
          >
            Platform APIs
          </button>
        </div>
        <span className="text-[0.65rem] text-success">{tab === "env" ? "AES-256 encrypted" : "200 OK · 38ms"}</span>
      </div>

      {tab === "env" ? (
        <div className="my-auto grid gap-1.5">
          {[
            { k: "DATABASE_URL", badge: "ENCRYPTED", tone: "text-muted-foreground" },
            { k: "JWT_SECRET", badge: "UPDATED", tone: "text-brand-ink" },
            { k: "DEPLOGRAM_API_KEY", badge: "NEW", tone: "text-success" },
          ].map((row) => (
            <div key={row.k} className="flex items-center justify-between rounded-lg border border-border/60 bg-card/80 px-3 py-2">
              <span className="truncate text-foreground">{row.k}</span>
              <span className="flex items-center gap-3">
                <span className="hidden text-muted-foreground/60 sm:inline">••••••••••••</span>
                <span className={cn("text-[0.625rem]", row.tone)}>{row.badge}</span>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <pre className="my-auto overflow-x-auto rounded-lg border border-border/60 bg-card/80 p-3.5 text-[0.72rem] leading-relaxed text-foreground/90">
{`await fetch("https://api.deplogram.app/v1/otp/send", {
  method: "POST",
  headers: { Authorization: "Bearer dpl_live_…" },
  body: JSON.stringify({ to: "+2348012345678", channel: "sms" })
})`}
        </pre>
      )}

      <div className="flex items-center justify-between text-[0.65rem] text-muted-foreground">
        <span>{tab === "env" ? "+1 added · ~1 updated · write-only" : "OTP · Email · Images · QR on one key"}</span>
        <span className="text-brand-ink">Your Galley</span>
      </div>
    </div>
  )
}

function RollbackVisual() {
  const ref = React.useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { amount: 0.25 })
  const reduceMotion = useReducedMotion()
  const [requests, setRequests] = React.useState(24480)
  const [liveIndex, setLiveIndex] = React.useState(0)

  React.useEffect(() => {
    if (reduceMotion || !inView) return
    const tick = window.setInterval(() => setRequests((r) => r + Math.floor(Math.random() * 9 + 3)), 900)
    const swap = window.setInterval(() => setLiveIndex((i) => (i === 0 ? 1 : 0)), 3200)
    return () => {
      window.clearInterval(tick)
      window.clearInterval(swap)
    }
  }, [reduceMotion, inView])

  const releases = [
    { id: "#43", sha: "8c41e0a", msg: "feat: webhook retry queue" },
    { id: "#42", sha: "40b927d", msg: "fix: checkout idempotency" },
  ]

  return (
    <div ref={ref} className="mkt-stage relative flex h-64 flex-col justify-between overflow-hidden rounded-lg p-4">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-45 mask-fade-edges" />

      <div className="relative flex items-center justify-between font-mono text-[0.6875rem] text-muted-foreground">
        <span>Zero-downtime traffic</span>
        <span className="inline-flex items-center gap-1.5 text-success">
          <StatusDot tone="success" motion="live" size="sm" />
          Healthy
        </span>
      </div>

      <div className="relative my-auto text-center">
        <p className="font-mono text-4xl font-medium tracking-tight text-foreground tabular-nums sm:text-5xl">
          {requests.toLocaleString("en-US")}
        </p>
        <p className="mt-1 font-mono text-[0.6875rem] text-muted-foreground">requests served without a dropped connection</p>
      </div>

      <div className="relative grid grid-cols-2 gap-2">
        {releases.map((rel, i) => {
          const isLive = i === liveIndex
          return (
            <div
              key={rel.id}
              className={cn(
                "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 font-mono text-[0.6875rem] transition-colors duration-300",
                isLive ? "border-brand/50 bg-brand/10 text-foreground" : "border-border/60 bg-card/80 text-muted-foreground",
              )}
            >
              <span className="truncate">
                {rel.id} · {rel.sha}
              </span>
              <span className={cn("shrink-0 text-[0.625rem]", isLive ? "text-brand-ink" : "text-muted-foreground")}>
                {isLive ? "LIVE" : "READY"}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Section 2: "Built for how you ship." — 3 vivid workflow cards + 2 wide interactive showcase cards.
 */
export function ShipShowcase() {
  const s = homeCopy.ship
  return (
    <SectionWrapper id="workflows">
      <Container>
        <FadeInUp className="grid max-w-2xl gap-3">
          <h2 className="font-heading text-heading font-medium tracking-tight text-balance">
            <AccentText text={s.title} />
          </h2>
          <p className="font-sans text-lead tracking-tight text-pretty text-muted-foreground">{s.description}</p>
        </FadeInUp>

        <div className="mt-10 grid gap-4 md:grid-cols-3">
          <FadeInUp>
            <GitWorkflowCard {...s.workflows[0]} />
          </FadeInUp>
          <FadeInUp delay={0.08}>
            <CodePadWorkflowCard {...s.workflows[1]} />
          </FadeInUp>
          <FadeInUp delay={0.16}>
            <DockerWorkflowCard {...s.workflows[2]} />
          </FadeInUp>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <FadeInUp>
            <div className="mkt-card flex flex-col gap-3.5 rounded-xl p-2.5">
              <SecretsApiVisual />
              <div className="flex items-end justify-between gap-3 px-2 pb-1.5">
                <div className="grid gap-1">
                  <h3 className="font-heading text-base font-medium tracking-tight">{s.deepDives.secrets.title}</h3>
                  <p className="font-sans text-xs leading-relaxed tracking-tight text-muted-foreground">{s.deepDives.secrets.description}</p>
                </div>
                <Link href={s.deepDives.secrets.href} className="shrink-0 font-mono text-xs text-brand-ink hover:underline">
                  Explore →
                </Link>
              </div>
            </div>
          </FadeInUp>
          <FadeInUp delay={0.08}>
            <div className="mkt-card flex flex-col gap-3.5 rounded-xl p-2.5">
              <RollbackVisual />
              <div className="flex items-end justify-between gap-3 px-2 pb-1.5">
                <div className="grid gap-1">
                  <h3 className="font-heading text-base font-medium tracking-tight">{s.deepDives.rollbacks.title}</h3>
                  <p className="font-sans text-xs leading-relaxed tracking-tight text-muted-foreground">{s.deepDives.rollbacks.description}</p>
                </div>
                <Link href={s.deepDives.rollbacks.href} className="shrink-0 font-mono text-xs text-brand-ink hover:underline">
                  Explore →
                </Link>
              </div>
            </div>
          </FadeInUp>
        </div>
      </Container>
    </SectionWrapper>
  )
}

// ── Section 3: "Everything in Your Galley" 4-Card Visual Strip ───────────────────

function MiniVisual({ id }: { id: "codepad" | "storage" | "utilities" | "apis" }) {
  if (id === "codepad") {
    return (
      <div className="mkt-stage flex h-32 flex-col justify-between rounded-lg p-3 font-mono text-[0.65rem]">
        <div className="flex items-center justify-between text-muted-foreground">
          <span>index.ts</span>
          <span className="rounded bg-brand/15 px-1.5 py-px text-brand-ink">Run ⌘↵</span>
        </div>
        <div className="grid gap-1 text-foreground/85">
          <span className="truncate">
            <span className="text-brand-ink">const</span> app = <span className="text-success">Hono</span>()
          </span>
          <span className="truncate text-muted-foreground">
            app.get(<span className="text-success">&quot;/&quot;</span>, c =&gt; c.text(<span className="text-success">&quot;live&quot;</span>))
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-success">
          <span className="size-1.5 rounded-full bg-success animate-pulse-dot" />
          Ready in 140ms
        </div>
      </div>
    )
  }
  if (id === "storage") {
    return (
      <div className="mkt-stage flex h-32 flex-col justify-between rounded-lg p-3 font-mono text-[0.65rem]">
        <div className="flex items-center justify-between text-muted-foreground">
          <span>/uploads</span>
          <span className="tabular-nums">1.8 / 10 GB</span>
        </div>
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between rounded bg-card px-2 py-1">
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <Icon name="folder" size="xs" className="text-brand-ink" />
              assets
            </span>
            <span className="text-muted-foreground">14 files</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full w-2/3 rounded-full bg-brand" />
          </div>
        </div>
        <span className="text-muted-foreground">Direct signed URLs</span>
      </div>
    )
  }
  if (id === "utilities") {
    return (
      <div className="mkt-stage flex h-32 flex-col justify-between rounded-lg p-3 font-mono text-[0.65rem]">
        <div className="grid grid-cols-3 gap-1">
          {["JSON", "JWT", "Base64", "Regex", "Cron", "Hooks"].map((tool) => (
            <span
              key={tool}
              className={cn(
                "rounded border px-1.5 py-0.5 text-center text-[0.6rem]",
                tool === "JWT" ? "border-brand/50 bg-brand/15 text-brand-ink" : "border-border/60 bg-card text-muted-foreground",
              )}
            >
              {tool}
            </span>
          ))}
        </div>
        <div className="rounded bg-card px-2 py-1.5 text-muted-foreground">
          <span className="text-success">✓</span> Valid JWT · exp in 29d
        </div>
      </div>
    )
  }
  return (
    <div className="mkt-stage flex h-32 flex-col justify-between rounded-lg p-3 font-mono text-[0.65rem]">
      <div className="grid gap-1">
        {[
          { ep: "/v1/otp/send", ms: "32ms" },
          { ep: "/v1/email/send", ms: "41ms" },
          { ep: "/v1/images/transform", ms: "54ms" },
        ].map((row) => (
          <div key={row.ep} className="flex items-center justify-between rounded bg-card px-2 py-1">
            <span className="truncate text-foreground">{row.ep}</span>
            <span className="shrink-0 text-success tabular-nums">{row.ms}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function SuiteShowcase() {
  const s = homeCopy.suite
  return (
    <SectionWrapper id="galley">
      <Container>
        <FadeInUp className="grid max-w-2xl gap-2">
          <h2 className="font-heading text-heading font-medium tracking-tight text-balance">
            <AccentText text={s.title} />
          </h2>
          <p className="font-sans text-lead tracking-tight text-pretty text-muted-foreground">{s.description}</p>
        </FadeInUp>

        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {s.items.map((item, i) => (
            <FadeInUp key={item.id} delay={i * 0.06}>
              <Link
                href={item.href}
                className="mkt-card group flex h-full flex-col gap-3 rounded-xl p-2.5 transition-all duration-300 ease-out-expo hover:-translate-y-0.5 hover:border-foreground/25"
              >
                <MiniVisual id={item.id} />
                <div className="grid gap-1 px-1 pb-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-heading text-sm font-medium text-foreground">{item.title}</h3>
                    <Icon
                      name="arrow-up-right"
                      size="xs"
                      className="text-muted-foreground transition-transform duration-300 ease-out-expo group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground"
                    />
                  </div>
                  <p className="font-sans text-xs leading-relaxed tracking-tight text-muted-foreground">{item.description}</p>
                </div>
              </Link>
            </FadeInUp>
          ))}
        </div>
      </Container>
    </SectionWrapper>
  )
}

"use client"

import * as React from "react"

import { runtimes } from "@/content/runtimes"
import { cn } from "@/lib/utils"
import { formatRelativeTime, shortSha } from "@/lib/format"
import type { BuildStep, Deployment } from "@/features/deployments/deployments"
import { Icon, type IconName } from "@/components/shared/icon"
import { StatusDot, type StatusMotion, type StatusTone } from "@/components/shared/status-dot"

type NodeState = "done" | "current" | "failed" | "pending" | "skipped" | "live"

type PipelineNode = {
  id: string
  eyebrow: string
  icon: IconName
  title: React.ReactNode
  /** A command, commit, or routing detail. */
  detail: React.ReactNode
  status: string
  state: NodeState
  /** For the duration readout; ticks while `until` is null and the node is current. */
  since?: string | null
  until?: string | null
}

const dot: Record<NodeState, { tone: StatusTone; motion: StatusMotion; dim?: boolean }> = {
  done: { tone: "success", motion: "still" },
  current: { tone: "progress", motion: "progress" },
  failed: { tone: "danger", motion: "still" },
  pending: { tone: "muted", motion: "still" },
  skipped: { tone: "muted", motion: "still", dim: true },
  live: { tone: "success", motion: "live" },
}

/** 2840 → "2.8s", 74_000 → "1m 14s". */
function formatSpan(ms: number) {
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
}

function Duration({ since, until, live }: { since?: string | null; until?: string | null; live: boolean }) {
  const [now, setNow] = React.useState<number | null>(null)
  React.useEffect(() => {
    if (!since || !live || until) return
    const tick = () => setNow(Date.now())
    tick()
    const id = window.setInterval(tick, 100)
    return () => window.clearInterval(id)
  }, [since, live, until])
  if (!since) return null
  const end = until ? new Date(until).getTime() : live ? now : null
  if (end == null) return null
  return <span className="tabular-nums">{formatSpan(Math.max(0, end - new Date(since).getTime()))}</span>
}

/** Where each stage stands, from the deployment's state (QUEUED → BUILDING → BUILT → DEPLOYING → RUNNING). */
function nodesFor(deployment: Deployment, steps: readonly BuildStep[] = []): PipelineNode[] {
  const { state, live, trigger, config, commit } = deployment
  const providerAccepted = Boolean(deployment.providerReleaseId)
  const step = (id: BuildStep["id"]) => steps.find((s) => s.id === id)
  const clone = step("clone")
  const install = step("install")
  const cloning = clone?.state === "running"
  const sourceFailed = clone?.state === "failed"
  const installing = install?.state === "running"
  const installFailed = install?.state === "failed"
  const failedAt = sourceFailed ? "source" : installFailed ? "build" : { BUILD_FAILED: "build", DEPLOY_FAILED: "deploy", CRASHED: "live" }[state as string]
  const order = ["source", "build", "deploy", "live"]
  const reached = { QUEUED: 1, BUILDING: 1, BUILT: 2, DEPLOYING: 2, RUNNING: 3, BUILD_FAILED: 1, DEPLOY_FAILED: 2, CRASHED: 3, DELETED: -1 }[state]
  const stateOf = (id: string): NodeState => {
    const i = order.indexOf(id)
    if (state === "DELETED") return "skipped"
    if (failedAt === id) return "failed"
    if (failedAt && i > order.indexOf(failedAt)) return "skipped"
    if (i < reached) return "done"
    if (i === reached) return state === "RUNNING" ? (live ? "live" : "done") : state === "QUEUED" ? "pending" : "current"
    return "pending"
  }
  const rollback = trigger === "rollback"
  const build = installing || installFailed ? install : step("build")
  const deploy = step("deploy")
  const eventState = (id: BuildStep["id"]): NodeState | undefined => {
    const current = step(id)?.state
    if (current === "running") return "current"
    if (current === "succeeded") return "done"
    if (current === "failed") return "failed"
    if (current === "skipped") return "skipped"
    return undefined
  }
  function getBuildState(): NodeState {
    if (rollback || sourceFailed) return "skipped"
    if (cloning) return "pending"
    if (installFailed) return "failed"
    if (installing) return "current"
    if (state === "BUILD_FAILED") return "failed"
    return eventState("build") ?? (state === "DEPLOY_FAILED" && !providerAccepted ? "skipped" : stateOf("build"))
  }
  const buildState = getBuildState()
  const deployState = buildState === "failed" || sourceFailed ? "skipped" : eventState("deploy") ?? stateOf("deploy")
  const liveState = deployState === "failed" || buildState === "failed" ? "skipped" : stateOf("live")

  return [
    {
      id: "source",
      eyebrow: "Source",
      icon: "github",
      title: (
        <span className="flex min-w-0 items-center gap-1.5">
          <Icon name="git-branch" size="xs" className="shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-[0.85rem]">{commit.branch}</span>
        </span>
      ),
      detail: (
        <>
          <span className="text-foreground" title={commit.sha}>{shortSha(commit.sha)}</span> <span className="text-muted-foreground">{commit.message}</span>
        </>
      ),
      status: sourceFailed ? "Clone failed" : cloning ? "Cloning…" : `${commit.author.name} · ${formatRelativeTime(deployment.createdAt)}`,
      state: sourceFailed ? "failed" : cloning ? "current" : "done",
    },
    {
      id: "build",
      eyebrow: "Build",
      icon: runtimes.find((runtime) => runtime.id === deployment.runtime)?.icon ?? "hammer",
      title: config.runtimeVersion,
      detail: config.buildCommand ? `$ ${config.buildCommand}` : "No build command",
      status: rollback
        ? `Reused the build of ${shortSha(commit.sha)}`
        : { done: "Built", current: installing ? "Installing dependencies…" : "Building…", failed: installFailed ? "Install failed" : "Build failed", pending: state === "QUEUED" ? "Queued" : "Waiting", skipped: "Skipped", live: "Built" }[buildState],
      state: buildState,
      since: build?.startedAt,
      until: build?.endedAt,
    },
    {
      id: "deploy",
      eyebrow: "Deploy",
      icon: config.port ? "container" : "upload",
      title: config.port ? `Container · port ${config.port}` : "Static files",
      detail: config.port ? (config.startCommand ? `$ ${config.startCommand}` : "Default start command") : "Static hosting",
      status: { done: "Healthy", current: state === "BUILT" ? "Starting…" : "Deploying…", failed: providerAccepted ? "Deployment failed" : "Release was rejected", pending: "Waiting for the build", skipped: "Didn't run", live: "Healthy" }[deployState],
      state: deployState,
      since: deploy?.startedAt,
      until: deploy?.endedAt,
    },
    {
      id: "live",
      eyebrow: "Live",
      icon: "network",
      title: deployment.url ? (
        <a href={`https://${deployment.url}`} target="_blank" rel="noreferrer" className="hover:underline">
          {deployment.url}
        </a>
      ) : state === "RUNNING" ? (
        "Replaced"
      ) : (
        liveState === "skipped" ? "Unpublished" : "Not live yet"
      ),
      detail:
        liveState === "live"
          ? "Serving traffic"
          : state === "CRASHED"
            ? "The process exited — see the log"
            : state === "RUNNING"
              ? "A newer deployment is serving traffic"
              : liveState === "skipped"
                ? "No traffic routed to this release"
                : "Goes live after a healthy deploy",
      status: { done: "Ready", current: "Switching traffic…", failed: "Crashed", pending: "Waiting", skipped: "Skipped", live: "Live" }[liveState],
      state: liveState,
    },
  ]
}

function Stage({ node, index }: { node: PipelineNode; index: number }) {
  const active = node.state === "current"
  const failed = node.state === "failed"
  const waiting = node.state === "pending" || node.state === "skipped"

  return (
    <li
      aria-current={active ? "step" : undefined}
      className={cn(
        "relative grid min-w-0 grid-cols-1 items-center gap-y-1 p-4 @min-[50rem]:block @min-[50rem]:p-5",
        active && "bg-brand/[0.055]",
        failed && "bg-destructive/[0.055]"
      )}
    >
      <div className="col-span-full flex items-center gap-3 @min-[50rem]:mb-4">
        <span className={cn(
          "surface-raised grid size-9 shrink-0 place-items-center rounded-xl",
          active && "text-brand-ink ring-1 ring-brand/40",
          failed && "text-destructive",
          waiting && "text-muted-foreground"
        )}>
          <Icon name={node.icon} />
        </span>
        <span className="text-sm font-medium">{node.eyebrow}</span>
        <span aria-hidden className={cn("ml-auto flex gap-[3px]", active ? "text-brand" : failed ? "text-destructive" : waiting ? "text-foreground/10" : "text-foreground/30")}>
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className={cn("size-1 rounded-[1px] bg-current", active && "motion-safe:animate-pulse")} style={{ animationDelay: `${i * 130}ms` }} />
          ))}
        </span>
      </div>
      <div className="col-span-full min-w-0 pl-12 @min-[50rem]:pl-0">
        <div className={cn("truncate text-sm font-medium", waiting && "text-muted-foreground")}>{node.title}</div>
        <div className="mt-0.5 truncate text-xs text-muted-foreground" title={typeof node.detail === "string" ? node.detail : undefined}>{node.detail}</div>
      </div>
      <div className={cn("col-span-full flex items-center gap-2 pl-12 text-xs text-muted-foreground @min-[50rem]:mt-5 @min-[50rem]:pl-0", active && "text-brand-ink", failed && "text-destructive")}>
        <StatusDot {...dot[node.state]} size="sm" />
        {failed ? <a className="truncate underline underline-offset-4" href="#logs">{node.status}</a> : <span className="truncate">{node.status}</span>}
        <span className="ml-auto shrink-0"><Duration since={node.since} until={node.until} live={active} /></span>
      </div>
      {index < 3 && (
        <span aria-hidden className="surface-raised absolute -bottom-2.5 left-6 z-10 grid size-5 place-items-center rounded-full text-muted-foreground @min-[50rem]:top-7 @min-[50rem]:-right-2.5 @min-[50rem]:left-auto">
          <Icon name="chevron-right" size="xs" className="rotate-90 @min-[50rem]:rotate-0" />
        </span>
      )}
    </li>
  )
}

export function DeploymentPipeline({ deployment, steps, className, children }: { deployment: Deployment; steps?: readonly BuildStep[]; className?: string; children?: React.ReactNode }) {
  return (
    <section aria-label="Deployment pipeline" className={cn("@container overflow-hidden rounded-2xl border border-border/70 bg-card", className)}>
      <ol className="workspace-grid grid divide-y divide-border/70 @min-[50rem]:grid-cols-4 @min-[50rem]:divide-x @min-[50rem]:divide-y-0">
        {nodesFor(deployment, steps).map((node, index) => <Stage key={node.id} node={node} index={index} />)}
      </ol>
      {children && <div className="surface-band border-t border-border/60 px-4 py-4 @min-[50rem]:px-5">{children}</div>}
    </section>
  )
}

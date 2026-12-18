"use client"

import * as React from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"
import { useWatch } from "react-hook-form"
import { z } from "zod"

import { cn } from "@/lib/utils"
import { Icon } from "@/components/shared/icon"
import { runtimes } from "@/content/runtimes"
import { nameAvailabilityQuery, staticRuntimes, useBranches, useCreateProject, useDetection, useRepositories, type Repository } from "@/features/deploy/deploy"
import { newDeploymentDefaults, newDeploymentSchema, toProjectName, type NewDeploymentValues } from "@/features/deploy/components/schema"
import { RepoList } from "@/features/deploy/components/repo-list"
import { DeployConfig } from "@/features/deploy/components/deploy-config"
import { deploymentHref } from "@/features/deployments/components/use-deployment-actions"
import { notify } from "@/components/feedback"
import { apiFetch } from "@/lib/api-client"
import { Form, UnsavedChangesGuard, useFormDraft, useZodForm } from "@/components/forms"
import { Skeleton } from "@/components/ui/skeleton"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

const messageSchema = z.object({
  id: z.string(),
  text: z.string(),
  type: z.enum(["info", "warning", "error"]),
  createdAt: z.string(),
})
const messagesSchema = z.array(messageSchema)
type UserMessage = z.infer<typeof messageSchema>

const provisionClusterResponseSchema = z.object({
  cluster: z.null().or(z.object({
    id: z.string(),
    workspaceId: z.string(),
    kind: z.string(),
    name: z.string(),
    status: z.string(),
    provider: z.string(),
    createdAt: z.string(),
  })),
  hasCompute: z.boolean(),
})

/** A runtime's documented defaults, minus placeholders like "—" or "CMD from Dockerfile". */

/** A runtime's documented defaults, minus placeholders like "—" or "CMD from Dockerfile". */
function runtimeDefaults(runtimeId: string) {
  const runtime = runtimes.find((r) => r.id === runtimeId)
  const real = (value?: string) => (value && /^[a-z.]/i.test(value) && !value.startsWith("CMD") ? value : "")
  return { build: real(runtime?.buildCommand), start: real(runtime?.startCommand), port: /^\d+$/.test(runtime?.port ?? "") ? runtime!.port : "" }
}

function DeploymentSteps({ selected, submitting }: { selected: boolean; submitting: boolean }) {
  const current = submitting ? 2 : selected ? 1 : 0
  return (
    <ol aria-label="Deployment steps" className="workspace-grid grid grid-cols-3 overflow-hidden rounded-2xl border border-border/70 bg-card">
      {["Repository", "Configure", "Deploy"].map((label, i) => (
        <li key={label} aria-current={i === current ? "step" : undefined}
          className={cn("relative flex flex-col items-center justify-center gap-2 py-3 text-xs sm:flex-row sm:gap-3 sm:py-5 sm:text-sm",
            i === current ? "bg-brand/[0.05] font-medium" : "text-muted-foreground")}>
          <span className={cn("surface-raised grid size-7 place-items-center rounded-lg text-xs tabular-nums sm:size-8",
            i === current && "text-brand-ink ring-1 ring-brand/40", i < current && "text-success")}>
            {i < current ? <Icon name="check" size="xs" /> : `0${i + 1}`}
          </span>
          {label}
          {i < 2 && (
            <span aria-hidden className={cn("absolute right-0 grid translate-x-1/2 grid-cols-3 gap-[2px]", i < current ? "text-brand" : "text-muted-foreground/40")}>
              {[0, 4, 8, 10, 12].map((pixel) => (
                <span key={pixel} className="size-[3px] bg-current" style={{ gridArea: `${Math.floor(pixel / 3) + 1} / ${(pixel % 3) + 1}` }} />
              ))}
            </span>
          )}
        </li>
      ))}
    </ol>
  )
}

function ConfigSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl border border-border/70 bg-card">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <Skeleton className="h-8 w-28 rounded-full" />
          <Skeleton className="h-9 w-52 rounded-lg" />
        </div>
        <Skeleton className="h-4 w-36" />
      </div>
      <div className="grid gap-6 p-4 sm:p-6">
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-[4.25rem] rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-10 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    </div>
  )
}

/**
 * New deployment, adaptive single-screen flow:
 * - No repository chosen yet: full-width repository picker (no dead empty pane).
 * - Repository chosen (?repo=): focused single-screen configuration with an inline repository
 *   switcher and sticky Deploy bar. Detection pre-fills without clobbering edits; drafts survive
 *   refreshes (minus secret values); leaving with unsaved input asks first.
 */
export function NewDeployment() {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const queryClient = useQueryClient()

  const form = useZodForm(newDeploymentSchema, { defaultValues: newDeploymentDefaults })
  const draft = useFormDraft(form, "new-deployment", {
    transform: (v) => ({ ...v, env: (v.env ?? []).map((row) => ({ ...row, value: "" })) }),
  })

  const values = useWatch({ control: form.control }) as NewDeploymentValues
  const reposQuery = useRepositories("")
  const repositories = reposQuery.data
  const repository = repositories?.find((r) => r.id === values.repositoryId)
  const branches = useBranches(values.repositoryId || undefined)
  const detection = useDetection(values.repositoryId || undefined, values.branch || undefined, values.rootDirectory || "")
  const create = useCreateProject()

  // ── Welcome messages & compute provisioning ─────────────────────────────────────
  const [messages, setMessages] = React.useState<UserMessage[]>([])
  const [provisioning, setProvisioning] = React.useState(false)
  const [provisioned, setProvisioned] = React.useState(false)

  // Fetch user messages (welcome/warning messages) on mount
  React.useEffect(() => {
    void (async () => {
      try {
        const settings = await apiFetch<{ preferences: { messages: UserMessage[] } }>("/v1/me/settings", {
          method: "GET",
          schema: z.object({
            preferences: z.object({ messages: messagesSchema }),
          }),
        })
        setMessages(settings.preferences.messages)
      } catch {
        // settings endpoint may not include messages yet; silently continue
      }
    })()
  }, [])

  // Auto-provision a cluster when compute is available (only once per page load)
  React.useEffect(() => {
    let didProvision = false
    void (async () => {
      if (provisioned || didProvision) return
      try {
        const result = await apiFetch<{ cluster: { id: string } | null; hasCompute: boolean }>("/v1/workspace/provision-cluster", {
          method: "POST",
          schema: provisionClusterResponseSchema,
        })
        didProvision = true
        setProvisioned(true)
        if (result.hasCompute && result.cluster) {
          notify.info("Compute cluster ready", { description: "Your workspace now has compute available for deployments." })
        }
      } catch {
        // No compute available yet — deployments will be queued until a node is provisioned
      }
    })()
    return () => { didProvision = true }
  }, [provisioned])

  // ── Choosing / clearing a repository ──────────────────────────────────────────────
  const autoName = React.useRef("")
  const autoRuntime = React.useRef("")
  const lastFill = React.useRef<{ build: string; start: string; port: string } | null>(null)

  const choose = React.useCallback(
    (repo: Repository) => {
      if (repo.id === form.getValues("repositoryId")) return
      const name = form.getValues("name")
      const nextName = toProjectName(repo.fullName.split("/")[1] ?? repo.fullName)
      // A different repository starts fresh, except a name you typed yourself.
      form.reset(
        { ...newDeploymentDefaults, repositoryId: repo.id, branch: repo.defaultBranch, name: !name || name === autoName.current ? nextName : name },
        { keepDefaultValues: true }
      )
      autoName.current = nextName
      autoRuntime.current = ""
      lastFill.current = null
      router.replace(`${pathname}?repo=${repo.id}`, { scroll: false })
    },
    [form, pathname, router]
  )

  const clearSelection = React.useCallback(() => {
    draft.clear()
    form.reset(newDeploymentDefaults)
    autoName.current = ""
    autoRuntime.current = ""
    lastFill.current = null
    router.replace(pathname, { scroll: false })
  }, [draft, form, pathname, router])

  // Arriving with ?repo= (a shared link or refresh without a draft).
  const fromUrl = searchParams.get("repo")
  React.useEffect(() => {
    if (!fromUrl || form.getValues("repositoryId")) return
    const repo = repositories?.find((r) => r.id === fromUrl)
    if (repo) choose(repo)
  }, [fromUrl, repositories, choose, form])

  // ── Pre-filling from detection, without clobbering edits ─────────────────────────
  React.useEffect(() => {
    const detected = detection.data?.runtime
    if (!detected) return
    const current = form.getValues("runtime")
    if (!current || current === autoRuntime.current) {
      autoRuntime.current = detected
      form.setValue("runtime", detected, { shouldDirty: true })
    }
  }, [detection.data, form])

  React.useEffect(() => {
    if (!values.runtime) return
    const { buildCommand, startCommand, port } = form.getValues()
    const untouched = lastFill.current
      ? buildCommand === lastFill.current.build && startCommand === lastFill.current.start && port === lastFill.current.port
      : !buildCommand && !startCommand && !port
    if (!untouched) return
    const d = detection.data
    const next = d && d.runtime === values.runtime ? { build: d.buildCommand ?? "", start: d.startCommand ?? "", port: d.port ? String(d.port) : "" } : runtimeDefaults(values.runtime)
    if (staticRuntimes.includes(values.runtime)) Object.assign(next, { start: "", port: "" })
    form.setValue("buildCommand", next.build, { shouldDirty: true })
    form.setValue("startCommand", next.start, { shouldDirty: true })
    form.setValue("port", next.port, { shouldDirty: true })
    lastFill.current = next
  }, [values.runtime, detection.data, form])

  // ── Deploying ─────────────────────────────────────────────────────────────────────
  const onSubmit = async (v: NewDeploymentValues) => {
    const isStatic = staticRuntimes.includes(v.runtime)
    const name = v.name.trim()
    const availability = await queryClient.fetchQuery(nameAvailabilityQuery(name)).catch(() => null)
    if (availability && !availability.available) {
      form.setError("name", { type: "server", message: `${name} is taken${availability.suggestion ? ` — try ${availability.suggestion}` : ""}.` }, { shouldFocus: true })
      return
    }
    const result = await create.mutateAsync({
      name,
      repositoryId: v.repositoryId,
      branch: v.branch,
      runtime: v.runtime,
      config: {
        installCommand: v.installCommand || null,
        buildCommand: v.buildCommand || null,
        outputDirectory: v.outputDirectory || null,
        startCommand: isStatic ? null : v.startCommand || null,
        port: isStatic ? null : Number(v.port),
        rootDirectory: v.rootDirectory || null,
      },
      env: (v.env ?? []).filter((row) => row.key),
    })
    draft.clear()
    form.reset(newDeploymentDefaults)
    if (result.deployment.state === "QUEUED") {
      notify.info(`Deployment queued for ${result.project.name}`, { description: "Follow compute readiness and build progress on the deployment page." })
    } else if (result.deployment.state === "DEPLOY_FAILED") {
      notify.warning(`Deployment failed for ${result.project.name}`)
    } else {
      notify.success(`Deploying ${result.project.name}`, { description: "Follow build progress on the deployment page." })
    }
    router.push(deploymentHref(result.deployment))
  }

  const awaitingSelectedRepo = Boolean((fromUrl || values.repositoryId) && reposQuery.isPending && !repository)

  return (
    <Form form={form} onSubmit={onSubmit} className="grid min-w-0 grid-cols-1 gap-5">
      {messages.length > 0 && (
        <div className="grid gap-3">
          {messages.map((msg) => (
            <Alert
              key={msg.id}
              variant={msg.type === "error" ? "destructive" : "default"}
              className="rounded-xl border border-border/60"
            >
              <AlertDescription>{msg.text}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}
      <DeploymentSteps selected={Boolean(repository) || awaitingSelectedRepo} submitting={form.formState.isSubmitting} />
      {awaitingSelectedRepo ? (
        <ConfigSkeleton />
      ) : repository ? (
        <section
          aria-label="Deployment settings"
          className="animate-in flex min-w-0 flex-col overflow-clip rounded-2xl border border-border/70 bg-card duration-500 fade-in slide-in-from-bottom-1 ease-out-expo motion-reduce:animate-none"
        >
          <DeployConfig
            key={repository.id}
            repository={repository}
            repositories={repositories}
            onSelectRepository={choose}
            onBack={clearSelection}
            branches={branches.data}
            branchesLoading={branches.isPending}
            detection={detection.data}
            detecting={detection.isFetching && !detection.data}
            submitting={form.formState.isSubmitting}
          />
        </section>
      ) : (
        <RepoList onSelect={choose} />
      )}
      <UnsavedChangesGuard when={Boolean(repository) && form.formState.isDirty && !form.formState.isSubmitSuccessful} />
    </Form>
  )
}

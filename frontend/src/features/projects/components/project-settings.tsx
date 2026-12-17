"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { useController, useWatch } from "react-hook-form"
import { z } from "zod"

import { runtimes } from "@/content/runtimes"
import { cn } from "@/lib/utils"
import { formatRelativeTime } from "@/lib/format"
import { siteConfig } from "@/lib/site"
import { useProject, useUpdateProject, useDeleteProject, type Project, type ProjectUpdate } from "@/features/projects/projects"
import { useBranches, useNameAvailability, useRepositories } from "@/features/deploy/deploy"
import { projectNameSchema } from "@/features/deploy/components/schema"
import { useDeployment } from "@/features/deployments/deployments"
import { useDeploymentActions } from "@/features/deployments/components/use-deployment-actions"
import { CustomDomainManager } from "@/features/projects/components/custom-domain-manager"
import { ProjectGate } from "@/features/projects/components/project-gate"
import { PageHeader } from "@/components/app-shell/page"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon, type IconName } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SettingRow, SettingsTable, settingInputClass } from "@/components/shared/settings-table"
import { notify, useConfirm } from "@/components/feedback"
import { Form, FormRootError, UnsavedChangesGuard, useZodForm } from "@/components/forms"

const settingsSchema = z
  .object({
    name: projectNameSchema,
    branch: z.string().min(1, "Choose a branch"),
    installCommand: z.string().trim(),
    buildCommand: z.string().trim(),
    outputDirectory: z.string().trim(),
    startCommand: z.string().trim(),
    port: z.string().trim(),
    rootDirectory: z.string().trim(),
    isStatic: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.isStatic) return
    const port = Number(v.port)
    if (!v.port || !Number.isInteger(port) || port < 1 || port > 65535) ctx.addIssue({ code: "custom", path: ["port"], message: "Enter the port your app listens on (1–65535)" })
  })
type SettingsValues = z.input<typeof settingsSchema>

const valuesFrom = (p: Project): SettingsValues => ({
  name: p.name,
  branch: p.branch,
  installCommand: p.config.installCommand ?? "",
  buildCommand: p.config.buildCommand ?? "",
  outputDirectory: p.config.outputDirectory ?? "",
  startCommand: p.config.startCommand ?? "",
  port: p.config.port ? String(p.config.port) : "",
  rootDirectory: p.config.rootDirectory ?? "",
  isStatic: p.config.port === null,
})

function NameStatus({ control, current }: { control: ReturnType<typeof useZodForm<typeof settingsSchema>>["control"]; current: string }) {
  const name = useWatch({ control, name: "name" })?.trim() ?? ""
  const [debounced, setDebounced] = React.useState(name)
  React.useEffect(() => {
    const id = window.setTimeout(() => setDebounced(name), 350)
    return () => window.clearTimeout(id)
  }, [name])
  const changed = debounced !== current && projectNameSchema.safeParse(debounced).success
  const { data, isFetching } = useNameAvailability(changed ? debounced : "")
  if (name === current || !changed) return null
  if (isFetching || debounced !== name) return <Spinner className="size-3.5 shrink-0 text-muted-foreground" />
  if (!data) return null
  return data.available ? <span className="shrink-0 text-xs text-success">Available</span> : <span className="shrink-0 text-xs text-destructive">Taken</span>
}

function BranchPicker({ control, repository }: { control: ReturnType<typeof useZodForm<typeof settingsSchema>>["control"]; repository: string }) {
  const { field } = useController({ control, name: "branch" })
  const repos = useRepositories("")
  const repoId = repos.data?.find((r) => r.fullName === repository)?.id
  const branches = useBranches(repoId)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button type="button" aria-label={`Deployment branch: ${field.value}`} className={cn(settingInputClass, "flex items-center gap-2 text-left")}>
            <Icon name="git-branch" size="xs" className="text-muted-foreground" />
            <span className="flex-1 truncate">{field.value}</span>
            <Icon name="chevrons-up-down" size="xs" className="text-muted-foreground" />
          </button>
        }
      />
      <DropdownMenuContent align="start" className="w-64">
        {repos.isPending || (repoId && branches.isPending) ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading branches…</p>
        ) : !branches.data?.length ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">No branches available. Check your GitHub connection.</p>
        ) : (
          branches.data.map((b) => (
            <DropdownMenuItem key={b.name} onClick={() => field.onChange(b.name)}>
              <Icon name="git-branch" />
              <span className="grid min-w-0">
                <span className="truncate font-mono text-xs">{b.name}</span>
                <span className="truncate text-xs text-muted-foreground">{b.commit.message}</span>
              </span>
              {b.name === field.value && <Icon name="check" size="xs" className="ml-auto" />}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const sections = [
  { id: "general", title: "General", icon: "settings" },
  { id: "build", title: "Build & start", icon: "hammer" },
  { id: "domains", title: "Custom domains", icon: "network" },
  { id: "delete", title: "Delete project", icon: "trash" },
] as const

function SettingsNav({ project }: { project: Project }) {
  const runtime = runtimes.find((item) => item.id === project.runtime)
  return (
    <aside className="grid min-w-0 gap-3 self-start xl:sticky xl:top-20">
      <div className="workspace-grid hidden min-w-0 gap-3 rounded-2xl border border-border/70 bg-card p-5 xl:grid">
        <span className="surface-raised grid size-10 place-items-center rounded-xl">
          <Icon name={runtime?.icon ?? "package"} />
        </span>
        <div className="grid min-w-0">
          <p className="truncate font-medium" title={project.name}>{project.name}</p>
          <p className="truncate text-sm text-muted-foreground">{runtime?.name ?? project.runtime}</p>
        </div>
      </div>
      <nav aria-label="Project settings" className="grid grid-cols-2 gap-1 rounded-2xl border border-border/70 bg-card p-2 sm:grid-cols-4 xl:grid-cols-1">
        {sections.map(({ id, title, icon }) => (
          <a key={id} href={`#${id}`} className="flex items-center gap-2 rounded-lg px-2 py-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:text-sm xl:px-3">
            <Icon name={icon} size="xs" />
            {title}
          </a>
        ))}
      </nav>
    </aside>
  )
}

function Section({ id, title, icon, description, children }: { id: string; title: string; icon: IconName; description: string; children: React.ReactNode }) {
  return (
    <section id={id} className="grid min-w-0 scroll-mt-20 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 target:border-brand/40 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="surface-raised grid size-9 shrink-0 place-items-center rounded-xl text-brand-ink">
          <Icon name={icon} size="sm" />
        </span>
        <div className="grid gap-0.5">
          <h2 className="text-base font-medium tracking-tight">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
    </section>
  )
}

function SettingsForm({ project }: { project: Project }) {
  const router = useRouter()
  const confirm = useConfirm()
  const form = useZodForm(settingsSchema, { defaultValues: valuesFrom(project) })
  const { register, control, formState } = form
  const update = useUpdateProject(project.id)
  const remove = useDeleteProject()
  const latest = useDeployment(project.latest?.id ?? "")
  const { startRedeploy } = useDeploymentActions()
  const isStatic = project.config.port === null

  const onSubmit = async (v: SettingsValues) => {
    const changes: ProjectUpdate = {}
    if (v.name !== project.name) changes.name = v.name.trim()
    if (v.branch !== project.branch) changes.branch = v.branch
    const config: NonNullable<ProjectUpdate["config"]> = {}
    if (v.installCommand !== (project.config.installCommand ?? "")) config.installCommand = v.installCommand || null
    if (v.buildCommand !== (project.config.buildCommand ?? "")) config.buildCommand = v.buildCommand || null
    if (v.outputDirectory !== (project.config.outputDirectory ?? "")) config.outputDirectory = v.outputDirectory || null
    if (!isStatic && v.startCommand !== (project.config.startCommand ?? "")) config.startCommand = v.startCommand || null
    if (!isStatic && v.port !== String(project.config.port ?? "")) config.port = Number(v.port)
    if (v.rootDirectory !== (project.config.rootDirectory ?? "")) config.rootDirectory = v.rootDirectory || null
    if (Object.keys(config).length) changes.config = config

    const saved = await update.mutateAsync(changes)
    form.reset(valuesFrom(saved))
    const buildChanged = Boolean(changes.config || changes.branch)
    notify.success("Settings saved", {
      description: buildChanged ? "Build and start settings apply from the next deployment." : undefined,
      action: buildChanged && latest.data ? { label: "Redeploy now", onClick: () => void startRedeploy(latest.data!) } : undefined,
    })
  }

  const deleteProject = async () => {
    const confirmed = await confirm({
      tone: "destructive",
      title: `Delete ${project.name}?`,
      description: `${project.url ? `${project.url} goes offline immediately. ` : ""}All of its deployments, logs and environment variables are deleted. This can't be undone.`,
      confirmText: project.name,
      confirmLabel: "Delete project",
      action: () => remove.mutateAsync(project.id),
    })
    if (confirmed) {
      notify.success(`${project.name} was deleted`)
      router.replace("/dashboard/projects")
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <Form form={form} onSubmit={onSubmit} className="grid min-w-0 grid-cols-1 gap-5">
        <Section {...sections[0]} description="Set the project name and choose the branch to deploy.">
          <SettingsTable>
            <SettingRow label="Project name" htmlFor="set-name" error={formState.errors.name?.message} aside={<NameStatus control={control} current={project.name} />}>
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="flex min-w-0 flex-1 items-center">
                  <input id="set-name" {...register("name")} aria-invalid={Boolean(formState.errors.name)} autoComplete="off" spellCheck={false} className={cn(settingInputClass, "rounded-r-none")} />
                  <span className="surface-band hidden h-8 items-center rounded-r-md px-2.5 text-[0.8125rem] sm:flex text-muted-foreground">.{siteConfig.deployDomain}</span>
                </span>
                {project.url && <CopyButton value={project.url} label="Copy URL" />}
              </span>
            </SettingRow>
            <SettingRow label="Repository">
              <span className="flex min-w-0 items-center gap-2 px-2 text-sm">
                <Icon name="github" size="xs" className="text-muted-foreground" />
                <span className="truncate" title={project.repository}>{project.repository}</span>
              </span>
            </SettingRow>
            <SettingRow label="Branch" error={formState.errors.branch?.message}>
              <BranchPicker control={control} repository={project.repository} />
            </SettingRow>
            <SettingRow label="Created">
              <span className="px-2 text-sm text-muted-foreground">{formatRelativeTime(project.createdAt)}</span>
            </SettingRow>
          </SettingsTable>
        </Section>

        <Section {...sections[1]} description="Changes apply on the next deployment. A different runtime requires a new project.">
          <SettingsTable>
            <SettingRow label="Runtime">
              <span className="px-2 font-mono text-[0.8125rem] text-muted-foreground">{project.config.runtimeVersion}</span>
            </SettingRow>
            <SettingRow label="Install" htmlFor="set-install">
              <input id="set-install" {...register("installCommand")} spellCheck={false} placeholder="npm ci" className={settingInputClass} />
            </SettingRow>
            <SettingRow label="Build" htmlFor="set-build" error={formState.errors.buildCommand?.message}>
              <input id="set-build" {...register("buildCommand")} spellCheck={false} placeholder="No build command" className={settingInputClass} />
            </SettingRow>
            {isStatic ? (
              <SettingRow label="Serve">
                <span className="px-2 text-sm text-muted-foreground">Static files served from the output directory.</span>
              </SettingRow>
            ) : (
              <>
                <SettingRow label="Start" htmlFor="set-start" error={formState.errors.startCommand?.message}>
                  <input id="set-start" {...register("startCommand")} spellCheck={false} placeholder="npm start" className={settingInputClass} />
                </SettingRow>
                <SettingRow label="Port" htmlFor="set-port" error={formState.errors.port?.message}>
                  <input id="set-port" {...register("port")} aria-invalid={Boolean(formState.errors.port)} inputMode="numeric" className={cn(settingInputClass, "max-w-28")} />
                </SettingRow>
              </>
            )}
            <SettingRow label="Output directory" htmlFor="set-output">
              <input id="set-output" {...register("outputDirectory")} spellCheck={false} placeholder="dist" className={settingInputClass} />
            </SettingRow>
            <SettingRow label="Root directory" htmlFor="set-root">
              <input id="set-root" {...register("rootDirectory")} spellCheck={false} placeholder="./" className={settingInputClass} />
            </SettingRow>
          </SettingsTable>
        </Section>

        {formState.isDirty && (
          <div className="surface-raised sticky bottom-3 z-10 grid animate-in gap-2 rounded-2xl border border-brand/40 px-4 py-3 shadow-lg duration-300 fade-in slide-in-from-bottom-2">
            <FormRootError />
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-sm text-muted-foreground">Unsaved project changes</p>
              <Button type="button" variant="ghost" onClick={() => form.reset(valuesFrom(project))} disabled={formState.isSubmitting}>
                Discard
              </Button>
              <Button type="submit" loading={formState.isSubmitting}>
                Save changes
              </Button>
            </div>
          </div>
        )}
        <UnsavedChangesGuard when={formState.isDirty && !formState.isSubmitting} />
      </Form>

      <CustomDomainManager project={{ id: project.id, url: project.url, customDomains: project.config.customDomains ?? project.customDomains }} />
      <section id="delete" className="flex scroll-mt-20 flex-wrap items-center justify-between gap-4 rounded-2xl border border-destructive/30 bg-card p-4 target:border-destructive sm:p-5">
        <div className="grid max-w-md gap-1">
          <h2 className="text-base font-medium tracking-tight">Delete project</h2>
          <p className="text-sm text-muted-foreground">Permanently remove this project, its deployments, logs and environment variables.</p>
        </div>
        <Button type="button" variant="destructive" onClick={deleteProject} disabled={formState.isSubmitting}>
          <Icon name="trash" size="xs" />
          Delete project…
        </Button>
      </section>
    </div>
  )
}

/** Project › Settings: name, branch, build & start, and deleting the project. */
export function ProjectSettings({ projectId }: { projectId: string }) {
  const query = useProject(projectId)
  return (
    <ProjectGate query={query}>
      {(project) => (
        <div className="grid grid-cols-1 gap-6">
          <PageHeader title="Project settings" description={`Manage the source, build commands and domains for ${project.name}.`} />
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[13rem_minmax(0,1fr)]">
            <SettingsNav project={project} />
            <SettingsForm key={project.id} project={project} />
          </div>
        </div>
      )}
    </ProjectGate>
  )
}

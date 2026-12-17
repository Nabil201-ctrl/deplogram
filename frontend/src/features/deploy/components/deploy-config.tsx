"use client"

import * as React from "react"
import { useFormContext, useFormState, useWatch } from "react-hook-form"
import { z } from "zod"

import { cn } from "@/lib/utils"
import { formatRelativeTime, shortSha } from "@/lib/format"
import { siteConfig } from "@/lib/site"
import { runtimes } from "@/content/runtimes"
import { staticRuntimes, useNameAvailability, type Branch, type Detection, type Repository } from "@/features/deploy/deploy"
import { projectNameSchema, type NewDeploymentValues } from "@/features/deploy/components/schema"
import { EnvTable } from "@/features/deploy/components/env-table"
import { RootDirectoryPicker } from "@/features/deploy/components/root-directory-picker"
import { useUsage } from "@/features/usage/usage"
import { Icon, type IconName } from "@/components/shared/icon"
import { Spinner } from "@/components/ui/spinner"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { FormRootError } from "@/components/forms"
import { SettingRow, SettingsTable, settingInputClass } from "@/components/shared/settings-table"

// ── Repository switcher in config header ───────────────────────────────────────────

function RepoSwitcher({
  repository,
  repositories,
  onSelect,
}: {
  repository: Repository
  repositories?: Repository[]
  onSelect: (repo: Repository) => void
}) {
  const [filter, setFilter] = React.useState("")
  const [owner, name] = repository.fullName.split("/")
  const list = repositories ?? []
  const q = filter.trim().toLowerCase()
  const filtered = q ? list.filter((r) => r.fullName.toLowerCase().includes(q)) : list

  return (
    <DropdownMenu onOpenChange={(open) => !open && setFilter("")}>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={`Repository: ${repository.fullName}`}
            className="surface-raised inline-flex h-9 max-w-full min-w-0 items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors outline-none hover:bg-[color-mix(in_oklab,var(--surface-raised),var(--foreground)_5%)] focus-visible:ring-2 focus-visible:ring-ring/50"
          />
        }
      >
        <Icon name={repository.private ? "shield" : "github"} size="xs" className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">
          {owner && <span className="text-muted-foreground">{owner}/</span>}
          <span className="font-medium text-foreground">{name ?? repository.fullName}</span>
        </span>
        <Icon name="chevrons-up-down" size="xs" className="shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80 p-1.5">
        {list.length > 6 && (
          <div className="mb-1.5 px-0.5">
            <label className="relative flex items-center">
              <Icon name="search" size="xs" className="pointer-events-none absolute left-2.5 text-muted-foreground" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="Switch repository"
                aria-label="Filter repositories"
                className="surface-sunken h-8 w-full rounded-full pr-3 pl-8 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </label>
          </div>
        )}
        <div className="max-h-64 overflow-y-auto">
          {filtered.length === 0 ? (
            <p className="px-2.5 py-4 text-center text-xs text-muted-foreground">No repositories match.</p>
          ) : (
            filtered.map((r) => {
              const [rOwner, rName] = r.fullName.split("/")
              const active = r.id === repository.id
              return (
                <DropdownMenuItem key={r.id} onClick={() => onSelect(r)}>
                  <Icon name={r.private ? "shield" : "github"} size="xs" className="shrink-0 text-muted-foreground" />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-xs font-medium">{rName ?? r.fullName}</span>
                    {rOwner && <span className="truncate font-mono text-[0.6875rem] text-muted-foreground">{rOwner}</span>}
                  </span>
                  {r.projectId && <span className="size-1.5 shrink-0 rounded-full bg-success" title="Already deployed" />}
                  {active && <Icon name="check" size="xs" className="shrink-0" />}
                </DropdownMenuItem>
              )
            })
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// ── Fact tiles ─────────────────────────────────────────────────────────────────────

function Tile({ label, icon, children, className }: { label: string; icon: IconName; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("surface-raised grid min-w-0 content-start gap-1.5 rounded-xl px-3.5 py-3", className)}>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon name={icon} size="xs" />
        {label}
      </span>
      <div className="min-w-0 truncate font-mono text-[0.8125rem]">{children}</div>
    </div>
  )
}

function BranchTile({ branches, loading }: { branches?: Branch[]; loading: boolean }) {
  const { control, setValue } = useFormContext<NewDeploymentValues>()
  const branch = useWatch({ control, name: "branch" })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            disabled={loading}
            className="surface-raised grid min-w-0 content-start gap-1.5 rounded-xl px-3.5 py-3 text-left transition-colors outline-none hover:bg-[color-mix(in_oklab,var(--surface-raised),var(--foreground)_5%)] focus-visible:ring-2 focus-visible:ring-ring/50"
          />
        }
      >
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon name="git-branch" size="xs" />
          Branch
          <Icon name="chevrons-up-down" size="xs" className="ml-auto" />
        </span>
        <span className="truncate font-mono text-[0.8125rem]">{loading ? "…" : branch || "Choose"}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        {branches?.map((b) => (
          <DropdownMenuItem key={b.name} onClick={() => setValue("branch", b.name, { shouldDirty: true, shouldValidate: true })}>
            <Icon name="git-branch" />
            <span className="grid min-w-0">
              <span className="truncate font-mono text-xs">{b.name}</span>
              <span className="truncate text-xs text-muted-foreground">{b.commit.message}</span>
            </span>
            {b.name === branch && <Icon name="check" size="xs" className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// ── Runtime segment ────────────────────────────────────────────────────────────────

function RuntimeSegment({ detected }: { detected?: string | null }) {
  const { control, setValue } = useFormContext<NewDeploymentValues>()
  const runtime = useWatch({ control, name: "runtime" })
  const { errors } = useFormState({ control, name: "runtime" })
  return (
    <div className="grid gap-2">
      <div role="radiogroup" aria-label="Runtime" aria-invalid={Boolean(errors.runtime)} className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {runtimes.map((r) => {
          const selected = runtime === r.id
          return (
            <button
              key={r.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setValue("runtime", r.id, { shouldDirty: true, shouldValidate: true })}
              className={cn(
                "relative flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                selected
                  ? "border-brand/60 bg-brand/10 text-foreground ring-1 ring-brand/15"
                  : "border-border/70 text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <Icon name={r.icon} size="sm" filled={selected} />
              <span className="truncate">{r.name}</span>
              {r.id === detected && <span className="sr-only"> (detected)</span>}
              {selected && <Icon name="check" size="xs" className="ml-auto shrink-0 text-brand-ink" />}
            </button>
          )
        })}
      </div>
      {errors.runtime && <p className="text-xs text-destructive">{errors.runtime.message}</p>}
    </div>
  )
}

// ── Settings table ─────────────────────────────────────────────────────────────────

const inlineInput = settingInputClass

function NameStatus() {
  const { control } = useFormContext<NewDeploymentValues>()
  const name = useWatch({ control, name: "name" })?.trim() ?? ""
  const [debounced, setDebounced] = React.useState(name)
  React.useEffect(() => {
    const id = window.setTimeout(() => setDebounced(name), 350)
    return () => window.clearTimeout(id)
  }, [name])
  const valid = projectNameSchema.safeParse(debounced).success
  const { data, isFetching } = useNameAvailability(valid ? debounced : "")
  if (!name || !valid) return null
  if (isFetching || debounced !== name) return <Spinner className="size-3.5 shrink-0 text-muted-foreground" />
  if (!data) return null
  return data.available ? (
    <span className="flex shrink-0 items-center gap-1 text-xs text-success">
      <Icon name="check" size="xs" />
      Available
    </span>
  ) : (
    <span className="shrink-0 text-xs text-destructive">Taken{data.suggestion ? ` · try ${data.suggestion}` : ""}</span>
  )
}


function ConfigSettings({ repositoryId, branch }: { repositoryId: string; branch: string }) {
  const { control, register } = useFormContext<NewDeploymentValues>()
  const { errors } = useFormState({ control })
  const runtime = useWatch({ control, name: "runtime" })
  const isStatic = staticRuntimes.includes(runtime)
  return (
    <SettingsTable>
      <SettingRow label="Project name" htmlFor="cfg-name" error={errors.name?.message} aside={<NameStatus />}>
        <span className="flex min-w-0 flex-1 items-center">
          <input id="cfg-name" {...register("name")} aria-invalid={Boolean(errors.name)} autoComplete="off" spellCheck={false} placeholder="my-project" className={cn(inlineInput, "rounded-r-none")} />
          <span className="surface-band flex h-8 shrink-0 items-center rounded-r-md px-2 font-mono text-[0.8125rem] text-muted-foreground">.{siteConfig.deployDomain}</span>
        </span>
      </SettingRow>
      <div className="flex items-start gap-3 border-b border-border/60 px-3.5 py-3">
        <Icon name="server" size="sm" className="mt-0.5 shrink-0 text-muted-foreground" />
        <div className="grid min-w-0 gap-1">
          <p className="text-sm font-medium">Workspace cluster</p>
          <p className="text-xs text-muted-foreground">
            This project shares CPU, memory and storage with other projects in your workspace.
          </p>
        </div>
        <span className="ml-auto shrink-0 rounded-full border border-border px-2 py-1 text-[0.6875rem] text-muted-foreground">Shared</span>
      </div>
      <SettingRow label="Install" htmlFor="cfg-install">
        <input id="cfg-install" {...register("installCommand")} spellCheck={false} placeholder="npm ci" className={inlineInput} />
      </SettingRow>
      <SettingRow label="Build" htmlFor="cfg-build" error={errors.buildCommand?.message}>
        <input id="cfg-build" {...register("buildCommand")} spellCheck={false} placeholder="nothing to build" className={inlineInput} />
      </SettingRow>
      {isStatic ? (
        <div className="grid border-b border-border/50 last:border-b-0 sm:grid-cols-[8.5rem_minmax(0,1fr)]">
          <span className="surface-band flex items-center px-3.5 pt-2.5 text-sm text-muted-foreground sm:border-r sm:border-border/50 sm:py-2.5">Serve</span>
          <span className="px-4 py-2.5 text-sm text-muted-foreground">Build output as static files — no start command or port.</span>
        </div>
      ) : (
        <>
          <SettingRow label="Start" htmlFor="cfg-start" error={errors.startCommand?.message}>
            <input
              id="cfg-start"
              {...register("startCommand")}
              aria-invalid={Boolean(errors.startCommand)}
              spellCheck={false}
              placeholder={runtime === "docker" ? "CMD from the Dockerfile" : "npm start"}
              className={inlineInput}
            />
          </SettingRow>
          <SettingRow label="Port" htmlFor="cfg-port" error={errors.port?.message}>
            <input id="cfg-port" {...register("port")} aria-invalid={Boolean(errors.port)} inputMode="numeric" placeholder="3000" className={cn(inlineInput, "max-w-28")} />
          </SettingRow>
        </>
      )}
      <SettingRow label="Output directory" htmlFor="cfg-output">
        <input id="cfg-output" {...register("outputDirectory")} spellCheck={false} placeholder="dist" className={inlineInput} />
      </SettingRow>
      <SettingRow label="Root directory" error={errors.rootDirectory?.message}>
        <RootDirectoryPicker repositoryId={repositoryId} branch={branch} />
      </SettingRow>
    </SettingsTable>
  )
}

// ── The pane ───────────────────────────────────────────────────────────────────────

function Section({ title, meta, children }: { title: string; meta?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="grid min-w-0 grid-cols-1 gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-medium tracking-tight">{title}</h3>
        {meta && <span className="text-xs text-muted-foreground">{meta}</span>}
      </div>
      {children}
    </section>
  )
}

function DeployBar({ submitting }: { submitting: boolean }) {
  const { control } = useFormContext<NewDeploymentValues>()
  const name = useWatch({ control, name: "name" })?.trim()
  const { data } = useUsage()
  const live = data?.limits.find((l) => l.id === "active_deployments")
  const full = live ? live.used >= live.limit : false
  const emptyValues = (useWatch({ control, name: "env" }) ?? []).filter((row) => row?.key && !row.value).length
  return (
    <div className="surface-band sticky bottom-0 z-10 mt-auto border-t border-border/60 px-4 py-3 shadow-[0_-8px_24px_rgb(0_0_0/0.06)] sm:px-6">
      <FormRootError className="mb-3" />
      {full && <p className="mb-2 text-xs text-destructive">All {live!.limit} live deployments on your plan are in use. Take a project offline to deploy another.</p>}
      {emptyValues > 0 && (
        <p className="mb-2 text-xs text-brand-ink">
          {emptyValues === 1 ? "1 variable has" : `${emptyValues} variables have`} no value and will be set to an empty string.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="min-w-0 flex-1 truncate font-mono text-sm">
          <span className="hidden text-muted-foreground sm:inline">https://</span>
          {name || <span className="text-muted-foreground/60">your-project</span>}
          <span className="text-muted-foreground">.{siteConfig.deployDomain}</span>
        </span>
        {live && (
          <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline" title="Current usage on your plan">
            {live.used} of {live.limit} live slots used
          </span>
        )}
        <Button type="submit" loading={submitting} disabled={full}>
          <Icon name="rocket" />
          Deploy
        </Button>
      </div>
    </div>
  )
}

/**
 * Single-screen deployment configuration for the chosen repository: header with back + repo
 * switcher, fact tiles (branch, commit, detected runtime, env), runtime chips, unified settings
 * table (including compute target), environment table, and sticky Deploy bar.
 */
export function DeployConfig({
  repository,
  repositories,
  onSelectRepository,
  onBack,
  branches,
  branchesLoading,
  detection,
  detecting,
  submitting,
}: {
  repository: Repository
  repositories?: Repository[]
  onSelectRepository: (repo: Repository) => void
  onBack: () => void
  branches?: Branch[]
  branchesLoading: boolean
  detection?: Detection
  detecting: boolean
  submitting: boolean
}) {
  const { control } = useFormContext<NewDeploymentValues>()
  const branchName = useWatch({ control, name: "branch" })
  const head = branches?.find((b) => b.name === branchName)
  const detectedRuntime = runtimes.find((r) => r.id === detection?.runtime)

  return (
    <div className="flex min-h-full min-w-0 flex-col">
      {/* Top context strip: return to list or switch repository inline */}
      <div className="surface-band flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onBack} className="-ml-1.5 px-2.5 text-muted-foreground hover:text-foreground">
            <Icon name="arrow-left" size="xs" />
            Repositories
          </Button>
          <span aria-hidden className="text-muted-foreground/40">/</span>
          <RepoSwitcher repository={repository} repositories={repositories} onSelect={onSelectRepository} />
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
          <span>{repository.private ? "private" : "public"}</span>
          <span aria-hidden>·</span>
          <span>updated {formatRelativeTime(repository.pushedAt ?? repository.updatedAt)}</span>
          {repository.projectId && (
            <span className="rounded-full border border-border/70 px-2 py-0.5 font-sans text-[0.6875rem] text-muted-foreground">
              Already deployed — creates a second project
            </span>
          )}
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-7 p-4 sm:p-6">
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <BranchTile branches={branches} loading={branchesLoading} />
          <Tile label="Commit" icon="git-commit">
            {head ? (
              <>
                <span title={head.commit.sha}>{shortSha(head.commit.sha)}</span> <span className="font-sans text-muted-foreground">{head.commit.message}</span>
              </>
            ) : (
              "…"
            )}
          </Tile>
          <Tile label="Detected" icon={detectedRuntime?.icon ?? "scan-search"}>
            {detecting ? (
              <span className="animate-text-shimmer bg-[linear-gradient(110deg,var(--muted-foreground)_40%,var(--foreground)_50%,var(--muted-foreground)_60%)] bg-size-[250%_100%] bg-clip-text font-sans text-transparent">
                Inspecting…
              </span>
            ) : detectedRuntime ? (
              detectedRuntime.name
            ) : (
              <span className="font-sans text-muted-foreground">Choose a runtime</span>
            )}
          </Tile>
          <Tile label=".env.example" icon="file-text">
            {detecting ? "…" : detection?.envExample.length ? `${detection.envExample.length} ${detection.envExample.length === 1 ? "variable" : "variables"}` : <span className="font-sans text-muted-foreground">None</span>}
          </Tile>
        </div>

        <Section title="Runtime" meta={detectedRuntime ? `Detected ${detectedRuntime.name}${detection?.evidence ? ` from ${detection.evidence}` : ""}` : undefined}>
          <RuntimeSegment detected={detection?.runtime} />
        </Section>

        <Section title="Build settings">
          <ConfigSettings repositoryId={repository.id} branch={branchName} />
        </Section>

        <Section title="Environment variables" meta="Encrypted values are masked after deployment.">
          <EnvTable suggestions={detection?.envExample} />
        </Section>
      </div>

      <DeployBar submitting={submitting} />
    </div>
  )
}

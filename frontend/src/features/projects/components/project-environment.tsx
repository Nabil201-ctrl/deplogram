"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { formatRelativeTime } from "@/lib/format"
import { useProject, useProjectEnv, useSaveProjectEnv, type EnvVarRecord, type Project } from "@/features/projects/projects"
import { useDeployment } from "@/features/deployments/deployments"
import { useDeploymentActions } from "@/features/deployments/components/use-deployment-actions"
import { ProjectGate } from "@/features/projects/components/project-gate"
import { ErrorState } from "@/components/app-shell/error-state"
import { PageHeader } from "@/components/app-shell/page"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { notify } from "@/components/feedback"
import { EnvImportDialog, UnsavedChangesGuard, envVarKeySchema, parseDotEnv, type EnvVar } from "@/components/forms"

type Row = {
  id: string
  key: string
  /** Typed value; null = keep the saved value. */
  value: string | null
  savedAt: string | null
  removed: boolean
}
type RowState = "saved" | "new" | "replacing" | "removing"

let rowId = 0
const nextId = () => `row-${++rowId}`
const fromSaved = (saved: EnvVarRecord[]): Row[] => saved.map((v) => ({ id: nextId(), key: v.key, value: null, savedAt: v.updatedAt, removed: false }))
const stateOf = (r: Row): RowState => (r.removed ? "removing" : !r.savedAt ? "new" : r.value !== null ? "replacing" : "saved")

const edge: Record<RowState, string> = {
  saved: "",
  new: "before:bg-success",
  replacing: "before:bg-brand",
  removing: "before:bg-destructive",
}
const tag: Record<Exclude<RowState, "saved">, { label: string; className: string }> = {
  new: { label: "new", className: "bg-success/15 text-success" },
  replacing: { label: "changed", className: "bg-brand/15 text-brand-ink" },
  removing: { label: "removing", className: "bg-destructive/15 text-destructive" },
}

const input =
  "surface-sunken h-10 w-full min-w-0 rounded-lg px-3.5 text-sm outline-none ring-1 ring-border/60 transition-[box-shadow,background-color] placeholder:text-muted-foreground hover:ring-border focus:surface-sunken focus:ring-ring/50 aria-invalid:ring-destructive/60"

function VariableRow({
  row,
  error,
  onChange,
  onPaste,
  onRemove,
}: {
  row: Row
  error?: string
  onChange: (patch: Partial<Row>) => void
  onPaste: (event: React.ClipboardEvent<HTMLInputElement>) => void
  onRemove: () => void
}) {
  const [shown, setShown] = React.useState(false)
  const state = stateOf(row)
  const isNew = state === "new"

  return (
    <li
      className={cn(
        "relative grid grid-cols-1 gap-1.5 border-b border-border/60 px-4 py-4 sm:px-5 last:border-b-0",
        "before:absolute before:inset-y-2.5 before:left-0 before:w-[2px] before:rounded-full",
        edge[state],
        state === "removing" && "bg-destructive/[0.04]"
      )}
    >
      <div className="grid grid-cols-1 items-center gap-x-4 gap-y-3 @min-[48rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_15rem]">
        {isNew ? (
          <input
            value={row.key}
            onChange={(e) => onChange({ key: e.target.value.toUpperCase().replace(/\s+/g, "_") })}
            onPaste={onPaste}
            placeholder="VARIABLE_NAME"
            aria-label="Variable name"
            aria-invalid={Boolean(error)}
            autoComplete="off"
            spellCheck={false}
            autoFocus={!row.key}
            className={input}
          />
        ) : (
          <span className={cn("flex min-w-0 items-center gap-2 text-sm font-medium", state === "removing" && "text-muted-foreground line-through")}>
            <span className="surface-raised grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground"><Icon name="key-round" size="xs" /></span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{row.key}</span>
          </span>
        )}

        {row.value === null || row.removed ? (
          <span className={cn("surface-sunken flex h-10 items-center justify-between gap-2 rounded-lg px-3.5 text-muted-foreground", state === "removing" && "opacity-50")}>
            <span aria-hidden className="truncate text-sm tracking-[0.15em]">••••••••••••</span>
            <span className="sr-only">Encrypted value</span>
            <time dateTime={row.savedAt!} title={new Date(row.savedAt!).toLocaleString()} className="shrink-0 text-xs">
              {formatRelativeTime(row.savedAt!)}
            </time>
          </span>
        ) : (
          <span className="relative flex min-w-0 items-center">
            <input
              value={row.value}
              onChange={(e) => onChange({ value: e.target.value })}
              type={shown ? "text" : "password"}
              placeholder={isNew ? "value" : "new value"}
              aria-label={`Value for ${row.key || "new variable"}`}
              autoComplete="new-password"
              spellCheck={false}
              autoFocus={!isNew}
              className={cn(input, "pr-10")}
            />
            <button
              type="button"
              onClick={() => setShown((v) => !v)}
              aria-label={shown ? "Hide value" : "Show value"}
              aria-pressed={shown}
              className="absolute right-2 flex size-7 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
            >
              <Icon name={shown ? "eye-off" : "eye"} size="xs" />
            </button>
          </span>
        )}

        <span className="flex flex-wrap items-center justify-end gap-1.5">
          {state !== "saved" && <span className={cn("mr-auto rounded-full px-2 py-0.5 text-xs", tag[state].className)}>{tag[state].label}</span>}
          {state === "removing" ? (
            <Button type="button" variant="ghost" size="xs" onClick={() => onChange({ removed: false })}>
              <Icon name="undo" />
              Undo
            </Button>
          ) : (
            <span className="flex items-center gap-1 [&>button]:px-3">
              {!isNew && (
                <Button type="button" variant="outline" size="sm" onClick={() => {
                  setShown(false)
                  onChange({ value: row.value === null ? "" : null })
                }}>
                  {row.value === null ? "Replace" : "Keep saved"}
                </Button>
              )}
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={() => { setShown(false); onRemove() }}>
                {isNew ? "Discard" : "Remove"}
              </Button>
            </span>
          )}
        </span>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </li>
  )
}

const versionOf = (variables: EnvVarRecord[]) =>
  JSON.stringify(variables.map(({ key, updatedAt }) => [key, updatedAt]).sort())

function Editor({ project, saved, refetch }: {
  project: Project
  saved: EnvVarRecord[]
  refetch: ReturnType<typeof useProjectEnv>["refetch"]
}) {
  // The API replaces the entire set. Preserve local edits across refetches and
  // require review if the server has changed since editing began.
  const version = versionOf(saved)
  const initial = React.useMemo(() => fromSaved(saved), [saved])
  const [draft, setDraft] = React.useState<{ rows: Row[]; version: string } | null>(null)
  const rows = draft?.rows ?? initial
  const setRows = (transform: (current: Row[]) => Row[]) => {
    setDraft((previous) => {
      const next = transform(previous?.rows ?? initial)
      return next.some((row) => stateOf(row) !== "saved") ? { rows: next, version: previous?.version ?? version } : null
    })
  }
  const [query, setQuery] = React.useState("")
  const [attempted, setAttempted] = React.useState(false)
  const [changesOnly, setChangesOnly] = React.useState(false)
  const [importOpen, setImportOpen] = React.useState(false)
  const [importText, setImportText] = React.useState("")
  const [dragging, setDragging] = React.useState(false)
  const save = useSaveProjectEnv(project.id)
  const [saving, setSaving] = React.useState(false)
  const conflict = draft !== null && draft.version !== version && !saving
  const latest = useDeployment(project.latest?.id ?? "")
  const { startRedeploy } = useDeploymentActions()

  const update = (id: string, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  const counts = rows.reduce((acc, r) => ({ ...acc, [stateOf(r)]: (acc[stateOf(r)] ?? 0) + 1 }), {} as Partial<Record<RowState, number>>)
  const changes = (counts.new ?? 0) + (counts.replacing ?? 0) + (counts.removing ?? 0)

  const errors = new Map<string, string>()
  const seen = new Set<string>()
  for (const r of rows) {
    if (r.removed) continue
    const parsed = envVarKeySchema.safeParse(r.key)
    if (!parsed.success) errors.set(r.id, parsed.error.issues[0].message)
    else if (seen.has(r.key.trim())) errors.set(r.id, `${r.key.trim()} is already defined above`)
    seen.add(r.key.trim())
  }

  const merge = (vars: EnvVar[]) => {
    setQuery("")
    setRows((all) => {
      const next = all.filter((r) => r.key || r.value)
      for (const v of vars) {
        const index = next.findIndex((r) => r.key === v.key)
        if (index !== -1) next[index] = { ...next[index], id: nextId(), value: v.value, removed: false }
        else next.push({ id: nextId(), key: v.key, value: v.value, savedAt: null, removed: false })
      }
      return [...next]
    })
    notify.success(`Imported ${vars.length} variable${vars.length === 1 ? "" : "s"}`, { description: "Review, then save." })
  }

  const onPaste = (id: string) => (event: React.ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text")
    if (!text.includes("\n") && !text.includes("=")) return
    if (!parseDotEnv(text).length) return
    event.preventDefault()
    setRows((all) => all.filter((r) => !(r.id === id && !r.key && !r.value)))
    setImportText(text)
    setImportOpen(true)
  }

  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault()
    setDragging(false)
    if (saving) return
    const file = event.dataTransfer.files?.[0]
    if (!file) return
    try {
      setImportText(await file.text())
      setImportOpen(true)
    } catch (error) {
      notify.error(error, { title: "Couldn’t read the file" })
    }
  }

  const addRow = () => {
    setQuery("")
    setRows((all) => [...all, { id: nextId(), key: "", value: "", savedAt: null, removed: false }])
  }

  const exportTemplate = () => {
    const active = rows.filter((r) => !r.removed && r.key.trim())
    const content = active.map((r) => `${r.key.trim()}=`).join("\n")
    const blob = new Blob([content + "\n"], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${project.name}.env.example`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    notify.success(`Exported ${active.length} keys as .env.example`)
  }

  const submit = async (redeploy: boolean) => {
    setAttempted(true)
    if (!draft || conflict || saving) return
    if (errors.size > 0) {
      setQuery("")
      return
    }
    setSaving(true)
    try {
      // Check metadata even if the cached list is still fresh in this tab.
      const latestVariables = await refetch({ throwOnError: true })
      if (!latestVariables.data || versionOf(latestVariables.data) !== draft.version) return
      await save.mutateAsync(
        rows.filter((r) => !r.removed).map((r) => ({ key: r.key.trim(), value: r.savedAt && r.value === null ? null : (r.value ?? "") }))
      )
      setDraft(null)
      setChangesOnly(false)
      setAttempted(false)
      if (redeploy && latest.data) {
        void startRedeploy(latest.data)
      } else {
        notify.success("Variables saved", {
          description: "They apply from the next deployment.",
          action: latest.data ? { label: "Redeploy now", onClick: () => void startRedeploy(latest.data!) } : undefined,
        })
      }
    } catch (error) {
      notify.error(error, { title: "Couldn't save the variables" })
    } finally {
      setSaving(false)
    }
  }

  const q = query.trim().toUpperCase()
  const reviewing = changesOnly && changes > 0
  const shown = rows.filter((r) => (!reviewing || stateOf(r) !== "saved") && (!q || r.key.toUpperCase().includes(q) || !r.key))
  const live = rows.filter((r) => !r.removed).length

  return (
    <div className="@container grid grid-cols-1 gap-4">
      <fieldset
        disabled={saving}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault()
            setDragging(true)
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn("relative min-w-0 rounded-2xl border border-border/70 bg-card transition-shadow", dragging && "ring-2 ring-brand/60")}
      >
        <div className="workspace-grid flex flex-wrap items-center justify-between gap-4 rounded-t-2xl border-b p-4 sm:p-5">
          <div className="flex items-center gap-3">
            <span className="surface-raised grid size-10 place-items-center rounded-xl text-brand-ink"><Icon name="shield" /></span>
            <div>
              <h2 className="text-base font-medium tracking-tight">{live} {live === 1 ? "variable" : "variables"}</h2>
              <p className="text-xs text-muted-foreground">Saved values stay encrypted and hidden.</p>
            </div>
          </div>
          <span className="flex flex-wrap gap-2 @max-[36rem]:w-full @max-[36rem]:[&>button]:px-2.5 @max-[36rem]:[&>button]:text-xs">
            {live > 0 && (
              <Button type="button" variant="outline" aria-label="Download .env.example" onClick={exportTemplate} title="Download variable names without secret values">
                <Icon name="download" />
                <span className="hidden @min-[36rem]:inline">.env.example</span>
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => (setImportText(""), setImportOpen(true))}>
              <Icon name="upload" />
              Import .env
            </Button>
            <Button type="button" onClick={addRow}>
              <Icon name="plus" />
              Add variable
            </Button>
          </span>
        </div>

        {rows.length > 0 && (
          <div className="surface-band flex flex-wrap items-center gap-3 border-b px-4 py-3 sm:px-5">
            <label className="surface-sunken relative flex h-9 min-w-40 flex-1 items-center gap-2 rounded-full border border-input px-3.5 focus-within:ring-2 focus-within:ring-ring/50 sm:max-w-72">
              <Icon name="search" size="xs" className="shrink-0 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setQuery("")}
                placeholder="Filter variables…"
                aria-label="Filter variables"
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
              {query && (
                <button type="button" aria-label="Clear filter" onClick={() => setQuery("")} className="text-muted-foreground hover:text-foreground">
                  <Icon name="x" size="xs" />
                </button>
              )}
            </label>
            {changes > 0 && (
              <Button type="button" size="sm" variant={reviewing ? "secondary" : "outline"} aria-pressed={reviewing} onClick={() => setChangesOnly(!reviewing)}>
                Changes only ({changes})
              </Button>
            )}
            <span className="ml-auto hidden text-xs text-muted-foreground sm:inline">Drop a .env file here to import</span>
          </div>
        )}
        <div className="overflow-hidden rounded-b-2xl">
          {dragging && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-card/85 backdrop-blur-sm">
              <p className="flex items-center gap-2 text-sm font-medium">
                <Icon name="upload" />
                Drop your .env to import it
              </p>
            </div>
          )}

          {rows.length === 0 ? (
            <div className="workspace-grid grid justify-items-center gap-3 px-6 py-14 text-center">
              <span className="surface-raised flex size-11 items-center justify-center rounded-xl text-muted-foreground">
                <Icon name="variable" />
              </span>
              <div className="grid gap-1">
                <p className="text-sm font-medium">No environment variables yet</p>
                <p className="text-sm text-muted-foreground">Add them one by one, import a .env, or drop the file here.</p>
              </div>
            </div>
          ) : (
            <ul className="grid grid-cols-1">
              {shown.map((r) => (
                <VariableRow
                  key={r.id}
                  row={r}
                  error={attempted || r.key ? errors.get(r.id) : undefined}
                  onChange={(patch) => update(r.id, patch)}
                  onPaste={onPaste(r.id)}
                  onRemove={() => (stateOf(r) === "new" ? setRows((all) => all.filter((x) => x.id !== r.id)) : update(r.id, { removed: true }))}
                />
              ))}
              {shown.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted-foreground">No variables match “{query.trim()}”.</li>}
            </ul>
          )}
        </div>
      </fieldset>

      {changes > 0 && (
        <div className="surface-raised sticky bottom-3 z-10 flex animate-in flex-wrap items-center gap-2 rounded-2xl border border-brand/40 p-3 shadow-lg duration-300 fade-in slide-in-from-bottom-2 motion-reduce:animate-none @max-[38rem]:[&>button]:px-2.5 @max-[38rem]:[&>button]:text-xs">
          {conflict && <p role="alert" className="w-full text-sm text-destructive">Variables changed elsewhere. Review your edits, then discard this draft to load the latest values.</p>}
          <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs @max-[38rem]:w-full @min-[38rem]:flex-1">
            {counts.new ? <span className="text-success">+{counts.new} added</span> : null}
            {counts.replacing ? <span className="text-brand-ink">~{counts.replacing} replaced</span> : null}
            {counts.removing ? <span className="text-destructive">−{counts.removing} removed</span> : null}
            <span className="hidden text-muted-foreground @min-[38rem]:inline">Applies on the next deployment</span>
          </p>
          <Button type="button" variant="ghost" onClick={() => (setDraft(null), setAttempted(false), setChangesOnly(false))} disabled={saving}>
            Discard
          </Button>
          <Button type="button" variant="outline" disabled={conflict} onClick={() => void submit(false)} loading={saving}>
            Save
          </Button>
          {latest.data && (
            <Button type="button" onClick={() => void submit(true)} disabled={saving || conflict}>
              <Icon name="rocket" />
              Save &amp; redeploy
            </Button>
          )}
        </div>
      )}

      <EnvImportDialog open={importOpen} onOpenChange={setImportOpen} existing={rows.filter((r) => !r.removed).map((r) => r.key)} onImport={merge} initialText={importText} />
      <UnsavedChangesGuard when={changes > 0} />
    </div>
  )
}

/** Project › Environment: the variables the app reads. Saved values are write-only. */
export function ProjectEnvironment({ projectId }: { projectId: string }) {
  const query = useProject(projectId)
  const env = useProjectEnv(projectId)
  return (
    <ProjectGate query={query}>
      {(project) => (
        <div className="grid grid-cols-1 gap-6">
          <PageHeader title="Environment" description={`Manage build and runtime variables for ${project.name}. Changes apply on the next deployment.`} />
          {env.isPending ? (
            <Skeleton className="h-64 rounded-2xl" />
          ) : env.isError && !env.data ? (
            <ErrorState title="Variables couldn’t be loaded." onRetry={() => env.refetch()} />
          ) : env.data ? (
            <Editor key={project.id} project={project} saved={env.data} refetch={env.refetch} />
          ) : null}
        </div>
      )}
    </ProjectGate>
  )
}

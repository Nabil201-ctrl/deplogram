"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { z } from "zod"

import { cn } from "@/lib/utils"
import { formatRelativeTime } from "@/lib/format"
import { runtimes } from "@/content/runtimes"
import {
  padTemplates,
  useCreatePad,
  useDeletePad,
  usePads,
  useRenamePad,
  type CreatablePadTemplate,
  type PadSummary,
} from "@/features/codepad/codepad"
import { projectNameSchema } from "@/features/deploy/components/schema"
import { useController } from "react-hook-form"
import { Form, FormRootError, TextField, useZodForm } from "@/components/forms"
import { errorMessage, notify, useConfirm } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { useLocalPreference } from "@/hooks/use-local-preference"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"

const runtimeOf = (id: string) => runtimes.find((r) => r.id === id)

const availableTemplates = padTemplates.filter((t) => t.available)
const upcomingTemplates = padTemplates.filter((t) => !t.available)
const availableTemplateIds = availableTemplates.map((t) => t.id) as [CreatablePadTemplate, ...CreatablePadTemplate[]]

const newPadSchema = z.object({
  name: projectNameSchema,
  template: z.enum(availableTemplateIds),
})

/** Opens the New pad dialog — a link to `?new=1`, so any button can open it. */
export function NewPadButton({ className }: { className?: string }) {
  return (
    <Link href="/dashboard/codepad?new=1" scroll={false} className={buttonVariants({ className })}>
      <Icon name="plus" /> New pad
    </Link>
  )
}

const templateMeta: Record<CreatablePadTemplate, string> = {
  static: "HTML · CSS · JS",
  node: "Node 22",
  python: "Python 3.12",
}

/**
 * "New pad": a name (valid project name, since a pad can become one) and a starter runtime.
 * Open while the URL has `?new`.
 */
export function NewPadDialog() {
  const router = useRouter()
  const pathname = usePathname()
  const open = useSearchParams().has("new")
  const onOpenChange = (next: boolean) => {
    if (!next) router.replace(pathname, { scroll: false })
  }
  const create = useCreatePad()
  const form = useZodForm(newPadSchema, { defaultValues: { name: "", template: "static" } })
  const { field: templateField } = useController({ control: form.control, name: "template" })
  const activeTemplate = padTemplates.find((t) => t.id === templateField.value) ?? padTemplates[0]

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) form.reset()
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New pad</DialogTitle>
          <DialogDescription>Name your pad and choose a starter template.</DialogDescription>
        </DialogHeader>
        <Form
          form={form}
          onSubmit={async (values) => {
            const pad = await create.mutateAsync(values)
            router.push(`/dashboard/codepad/${pad.id}`)
          }}
        >
          <TextField control={form.control} name="name" label="Name" placeholder="my-landing-page" mono autoFocus autoComplete="off" spellCheck={false} />

          <div className="grid gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium">Template</span>
              <span className="text-xs text-muted-foreground">{activeTemplate.description}</span>
            </div>
            <div role="radiogroup" aria-label="Template" className="surface-sunken grid grid-cols-1 gap-1.5 rounded-2xl p-1.5 sm:grid-cols-3">
              {availableTemplates.map((t) => {
                const selected = templateField.value === t.id
                const icon = runtimeOf(t.runtime)?.icon ?? "code"
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => templateField.onChange(t.id)}
                    className={cn(
                      "relative flex items-center gap-3 overflow-hidden rounded-xl p-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:flex-col sm:items-start",
                      selected ? "workspace-grid surface-raised ring-1 ring-brand/65" : "hover:bg-foreground/[0.04]"
                    )}
                  >
                    {selected && <span aria-hidden className="metal-brand absolute inset-x-0 top-0 h-[2.5px]" />}
                    <div className="flex shrink-0 items-start justify-between gap-1.5 sm:w-full">
                      <span
                        className={cn(
                          "flex size-8 items-center justify-center rounded-lg transition-colors",
                          selected ? "metal-brand text-brand-foreground" : "surface-band text-muted-foreground"
                        )}
                      >
                        <Icon name={icon} size="sm" filled={selected} />
                      </span>
                      {selected && <Icon name="check" size="xs" className="hidden text-brand-ink sm:block" />}
                    </div>
                    <span className="grid min-w-0 gap-0.5">
                      <span className="truncate text-sm font-medium text-foreground">{t.label}</span>
                      <span className="truncate font-mono text-[0.6875rem] text-muted-foreground">{templateMeta[t.id]}</span>
                    </span>
                  </button>
                )
              })}
            </div>
            {upcomingTemplates.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Coming soon · {upcomingTemplates.map((t) => t.label).join(", ")}
              </p>
            )}
          </div>

          <FormRootError />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={form.formState.isSubmitting}>
              Create pad
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

function RenamePadDialog({ pad, onClose }: { pad: PadSummary | null; onClose: () => void }) {
  const rename = useRenamePad(pad?.id ?? "")
  const [name, setName] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  React.useEffect(() => {
    setName(pad?.name ?? "")
    setError(null)
  }, [pad])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!pad) return
    const next = name.trim()
    if (!next || next === pad.name) return onClose()
    const parsed = projectNameSchema.safeParse(next)
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Enter a valid pad name.")
    try {
      await rename.mutateAsync(next)
      notify.success(`Renamed to ${next}`)
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  return (
    <Dialog open={pad != null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Rename pad</DialogTitle>
          <DialogDescription>Your pad name becomes the project name on first deploy.</DialogDescription>
        </DialogHeader>
        {pad && (
          <form onSubmit={submit} className="grid gap-4">
            <div className="grid gap-1.5">
              <label htmlFor="rename-pad-name" className="text-sm font-medium">
                Name
              </label>
              <Input
                id="rename-pad-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setError(null)
                }}
                autoFocus
                spellCheck={false}
                autoComplete="off"
                className="font-mono"
                aria-invalid={error ? true : undefined}
              />
              {error && <p className="text-xs text-destructive">{error}</p>}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={rename.isPending}>
                Rename
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Actions menu shared by grid cards and list rows. */
function PadActions({ pad, onRename }: { pad: PadSummary; onRename: () => void }) {
  const confirm = useConfirm()
  const remove = useDeletePad()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${pad.name}`} className="relative z-10" />}>
        <Icon name="more" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem render={<Link href={`/dashboard/codepad/${pad.id}`} />}>
          <Icon name="code" /> Open editor
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link href={`/dashboard/codepad/${pad.id}/metrics`} />}>
          <Icon name="cpu" /> View metrics
        </DropdownMenuItem>
        {pad.projectId && (
          <DropdownMenuItem render={<Link href={`/dashboard/projects/${pad.projectId}`} />}>
            <Icon name="folder" /> Open project
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onRename}>
          <Icon name="feather" /> Rename
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="destructive"
          onClick={() =>
            void confirm({
              title: `Delete ${pad.name}?`,
              description: pad.projectId
                ? "The pad and its files are deleted. The project it was deployed as keeps running."
                : "The pad and its files are deleted. This can't be undone.",
              confirmLabel: "Delete pad",
              tone: "destructive",
              action: async () => {
                await remove.mutateAsync(pad.id)
                notify.success(`${pad.name} was deleted`)
              },
            })
          }
        >
          <Icon name="trash" /> Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const coverLink = "outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring/60 focus-visible:after:ring-inset"

function DeployedBadge({ pad }: { pad: PadSummary }) {
  if (!pad.projectId) return null
  return (
    <Link
      href={`/dashboard/projects/${pad.projectId}`}
      className="relative z-10 inline-flex items-center gap-1.5 rounded-full bg-success/12 px-2.5 py-0.5 text-xs font-medium text-success transition-colors hover:bg-success/20"
    >
      <span className="size-1.5 rounded-full bg-current" />
      Deployed
    </Link>
  )
}

function PadRow({ pad, onRename }: { pad: PadSummary; onRename: () => void }) {
  const runtime = runtimeOf(pad.runtime)
  return (
    <li className="relative flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/45">
      <span className="surface-raised flex size-10 shrink-0 items-center justify-center rounded-xl">
        <Icon name={runtime?.icon ?? "code"} size="sm" />
      </span>
      <Link href={`/dashboard/codepad/${pad.id}`} className={cn("grid min-w-0 flex-1", coverLink)}>
        <span className="truncate text-sm font-semibold">{pad.name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {runtime?.name ?? pad.runtime} · {pad.fileCount} {pad.fileCount === 1 ? "file" : "files"}
        </span>
      </Link>
      <span className="hidden sm:inline">
        <DeployedBadge pad={pad} />
      </span>
      <span className="w-20 shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:w-24" title={new Date(pad.updatedAt).toLocaleString()}>
        {formatRelativeTime(pad.updatedAt)}
      </span>
      <PadActions pad={pad} onRename={onRename} />
    </li>
  )
}

function PadFolder({ pad, onRename }: { pad: PadSummary; onRename: () => void }) {
  const runtime = runtimeOf(pad.runtime)
  const shown = pad.paths.slice(0, 3)
  return (
    <li className="group/pad relative isolate flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border/80 bg-card shadow-sm transition-colors hover:border-foreground/25">
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 px-4">
        <div aria-hidden className="workspace-grid surface-band pointer-events-none col-span-full row-start-1 -mx-4 h-[4.625rem] border-b border-border/70" />
        <span className="surface-raised z-[1] col-start-1 row-start-1 flex size-10 shrink-0 items-center justify-center rounded-xl">
          <Icon name={runtime?.icon ?? "code"} size="sm" />
        </span>
        <Link href={`/dashboard/codepad/${pad.id}`} className={cn("z-[1] col-start-2 row-start-1 grid min-w-0", coverLink)}>
          <span className="truncate text-base font-semibold tracking-tight">{pad.name}</span>
          <span className="truncate text-xs text-muted-foreground">{runtime?.name ?? pad.runtime}</span>
        </Link>
        <span className="col-start-3 row-start-1 -mr-1.5">
          <PadActions pad={pad} onRename={onRename} />
        </span>
      </div>

      <ul aria-label="Files" className="grid gap-2 px-5 py-4 text-[0.8125rem] text-muted-foreground">
        {shown.map((path) => (
          <li key={path} className="flex min-w-0 items-center gap-2.5">
            <Icon name={fileIcon(path)} size="xs" className="shrink-0 opacity-75 transition-colors group-hover/pad:text-brand-ink" />
            <span className="truncate">{path}</span>
          </li>
        ))}
        {shown.length === 0 && <li className="font-sans">No files yet</li>}
      </ul>

      <div className="mx-4 mt-auto flex min-h-12 items-center justify-between gap-1 border-t border-border/65 text-xs text-muted-foreground">
        <span className="tabular-nums" title={new Date(pad.updatedAt).toLocaleString()}>
          {pad.fileCount} {pad.fileCount === 1 ? "file" : "files"} · {formatRelativeTime(pad.updatedAt)}
        </span>
        <DeployedBadge pad={pad} />
      </div>
    </li>
  )
}

function NewPadFolder() {
  return (
    <li className="min-w-0">
      <Link
        href="/dashboard/codepad?new=1"
        scroll={false}
        className="workspace-grid group/new flex h-full min-h-28 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-foreground/20 bg-card/50 text-sm font-medium text-muted-foreground transition-colors outline-none hover:border-brand/50 hover:bg-brand/5 hover:text-foreground sm:min-h-52 focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="flex items-center gap-3 text-brand-ink">
          <span aria-hidden className="h-1 w-7 bg-[repeating-linear-gradient(90deg,currentColor_0_4px,transparent_4px_7px)] opacity-60 motion-safe:group-hover/new:animate-[cable-flow_2s_linear_infinite]" />
          <span className="surface-raised grid size-10 place-items-center rounded-xl"><Icon name="plus" /></span>
          <span aria-hidden className="h-1 w-7 bg-[repeating-linear-gradient(90deg,currentColor_0_4px,transparent_4px_7px)] opacity-60 motion-safe:group-hover/new:animate-[cable-flow_2s_linear_infinite_reverse]" />
        </span>
        Create a pad
      </Link>
    </li>
  )
}

function fileIcon(path: string) {
  const ext = path.split(".").pop()?.toLowerCase()
  if (ext === "html" || ext === "htm") return "layout" as const
  if (ext === "json") return "braces" as const
  if (ext === "md" || ext === "txt") return "file-text" as const
  return "file-code" as const
}

const VIEWS = ["folders", "list"] as const
type PadSort = "updated" | "name" | "files"
type PadFilter = "all" | "static" | "node" | "python" | "deployed"

const sortLabels: Record<PadSort, string> = {
  updated: "Last updated",
  name: "Name",
  files: "Most files",
}

/** CodePad directory: pads as folders or list, with search, runtime filter, and sort. */
export function PadsList() {
  const { data, isPending, isError, refetch, isRefetching } = usePads()
  const [view, setView] = useLocalPreference("codepad:view", "folders", VIEWS)
  const [query, setQuery] = React.useState("")
  const [filter, setFilter] = React.useState<PadFilter>("all")
  const [sort, setSort] = React.useState<PadSort>("updated")
  const [renaming, setRenaming] = React.useState<PadSummary | null>(null)

  const filtered = React.useMemo(() => {
    if (!data) return []
    const q = query.trim().toLowerCase()
    const matches = data.filter((pad) => {
      if (filter === "deployed" && !pad.projectId) return false
      if (filter !== "all" && filter !== "deployed" && pad.runtime !== filter) return false
      if (q && !pad.name.toLowerCase().includes(q) && !pad.paths.some((p) => p.toLowerCase().includes(q))) return false
      return true
    })
    return [...matches].sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name)
      if (sort === "files") return b.fileCount - a.fileCount || b.updatedAt.localeCompare(a.updatedAt)
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }, [data, filter, query, sort])

  const filterOptions = React.useMemo(() => {
    const items = data ?? []
    const defs: { value: PadFilter; label: string; count: number }[] = [
      { value: "all", label: "All", count: items.length },
      { value: "static", label: "Static site", count: items.filter((p) => p.runtime === "static").length },
      { value: "node", label: "Node.js", count: items.filter((p) => p.runtime === "node").length },
      { value: "python", label: "Python", count: items.filter((p) => p.runtime === "python").length },
      { value: "deployed", label: "Deployed", count: items.filter((p) => Boolean(p.projectId)).length },
    ]
    return defs.filter((d) => d.value === "all" || d.value === filter || d.count > 0)
  }, [data, filter])

  if (isPending) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-56 rounded-2xl" />
        ))}
      </div>
    )
  }
  if (isError) return <ErrorState title="Your pads didn't load." onRetry={() => refetch()} retrying={isRefetching} />
  if (data.length === 0) {
    return (
      <EmptyState
        icon="code"
        title="Create your first pad"
        description="Start with a static site, a Node.js server, or a Python script."
        actions={<NewPadButton />}
      />
    )
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="surface-sunken relative flex h-9 w-full items-center gap-2 rounded-full border border-input px-3.5 focus-within:ring-2 focus-within:ring-ring/40 sm:max-w-sm sm:min-w-48 sm:flex-1">
          <Icon name="search" size="xs" className="shrink-0 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder="Search pads or files…"
            aria-label="Search pads"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="text-muted-foreground hover:text-foreground">
              <Icon name="x" size="xs" />
            </button>
          )}
        </label>

        <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:ml-auto sm:w-auto">
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" />}>
              <Icon name="sort-desc" />
              <span className="sr-only text-muted-foreground lg:not-sr-only">Sort:</span> {sortLabels[sort]}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuRadioGroup value={sort} onValueChange={(v) => setSort(v as PadSort)}>
                <DropdownMenuLabel>Sort by</DropdownMenuLabel>
                {(Object.keys(sortLabels) as PadSort[]).map((key) => (
                  <DropdownMenuRadioItem key={key} value={key}>
                    {sortLabels[key]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <Segmented
            label="Layout"
            value={view}
            onChange={setView}
            options={[
              { value: "folders", label: <ViewLabel icon="grid" text="Grid" /> },
              { value: "list", label: <ViewLabel icon="list" text="List" /> },
            ]}
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-x-2 overflow-x-auto border-b border-border/70 sm:justify-start sm:gap-x-5" role="group" aria-label="Filter pads">
        {filterOptions.map((opt) => {
          const active = filter === opt.value
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(opt.value)}
              className={cn(
                "inline-flex h-10 shrink-0 items-center gap-2 border-b-2 text-[0.8125rem] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                active
                  ? "border-brand text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              <span>{opt.label}</span>
              <span className={cn("hidden rounded-md px-1.5 py-px text-[0.6875rem] tabular-nums sm:inline", active ? "bg-brand/10 text-brand-ink" : "bg-muted text-muted-foreground")}>
                {opt.count}
              </span>
            </button>
          )
        })}
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          variant="plain"
          size="compact"
          icon="search"
          title={query ? `No pads match “${query}”.` : "No pads match this filter."}
          description="Try another search term or clear your filters."
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery("")
                setFilter("all")
              }}
            >
              Reset filters
            </Button>
          }
        />
      ) : view === "folders" ? (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((pad) => (
            <PadFolder key={pad.id} pad={pad} onRename={() => setRenaming(pad)} />
          ))}
          <NewPadFolder />
        </ul>
      ) : (
        <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/70 bg-card">
          {filtered.map((pad) => (
            <PadRow key={pad.id} pad={pad} onRename={() => setRenaming(pad)} />
          ))}
        </ul>
      )}

      <RenamePadDialog pad={renaming} onClose={() => setRenaming(null)} />
    </div>
  )
}

function ViewLabel({ icon, text }: { icon: "grid" | "list"; text: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <Icon name={icon} size="xs" />
      <span className="sr-only sm:not-sr-only">{text}</span>
    </span>
  )
}

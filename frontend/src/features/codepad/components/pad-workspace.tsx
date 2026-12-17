"use client"

import * as React from "react"
import { usePanelRef } from "react-resizable-panels"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"

import { cn } from "@/lib/utils"
import { ApiError } from "@/lib/api-client"
import { siteConfig } from "@/lib/site"
import { runtimes } from "@/content/runtimes"
import {
  closeTerminalSession,
  languageOf,
  padKeys,
  useDeleteFile,
  useDeployPad,
  usePad,
  useRenameFile,
  useRenamePad,
  useRunLogs,
  useRunPad,
  useSaveFile,
  useStopRunPad,
  useTerminalCommand,
  useTerminalOutput,
  type Pad,
  type TerminalOutputLine,
} from "@/features/codepad/codepad"
import { buildStaticPreview } from "@/features/codepad/preview"
import { projectNameSchema } from "@/features/deploy/components/schema"
import { CodeEditor, type CodeEditorHandle } from "@/components/code-editor/code-editor"
import { errorMessage, notify, useConfirm } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { StatusDot } from "@/components/shared/status-dot"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"
import { LogViewer, type LogLine } from "@/components/log-viewer"
import { useSidebarScope } from "@/components/app-shell/sidebar-state"
import { useRegisterCommands } from "@/components/command-palette/command-palette-provider"
import type { CommandSource } from "@/components/command-palette/types"
import { Segmented } from "@/components/shared/segmented"
import { deploymentHref } from "@/features/deployments/components/use-deployment-actions"
import { useIsMobile } from "@/hooks/use-mobile"

/**
 * CodePad workspace: files tree (with import/duplicate/download), multi-tab Monaco editor with
 * autosave + status bar, live run log stream & interactive terminal with history, live static
 * preview with responsive viewport presets, and one-click project deployment.
 */

const AUTOSAVE_MS = 800
const PREVIEW_MS = 300
const MAX_IMPORT_BYTES = 1024 * 1024

type Buffer = { value: string; saved: string }
type SaveState = { status: "idle" | "saving" | "saved" | "error"; at?: number; error?: string }

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)

export function PadWorkspace({ padId }: { padId: string }) {
  useSidebarScope("codepad", false)
  const { data: pad, isPending, isError, error, refetch, isRefetching } = usePad(padId)
  if (isPending) return <WorkspaceSkeleton />
  if (isError) {
    if (error instanceof ApiError && error.status === 404) {
      return (
        <div className="p-6">
          <EmptyState
            icon="code"
            title="That pad doesn't exist."
            description="It may have been deleted, or the link is wrong."
            actions={
              <Link href="/dashboard/codepad" className={buttonVariants({ variant: "outline" })}>
                All pads
              </Link>
            }
          />
        </div>
      )
    }
    return <ErrorState title="This pad didn't load." onRetry={() => refetch()} retrying={isRefetching} />
  }
  return <Workspace key={pad.id} pad={pad} />
}

const handleClass = "w-2 bg-transparent transition-colors hover:bg-brand/25 aria-[orientation=horizontal]:h-2"
const panelClass = "flex h-full min-h-0 flex-col overflow-hidden bg-card md:rounded-xl md:border md:border-border/80 md:shadow-sm"

function useWorkspacePanel() {
  const ref = usePanelRef()
  const [collapsed, setCollapsed] = React.useState(false)
  const onResize = React.useCallback(({ inPixels }: { inPixels: number }) => {
    setCollapsed(inPixels === 0)
  }, [])
  const expand = React.useCallback(() => ref.current?.expand(), [ref])

  return {
    props: { panelRef: ref, collapsible: true, onResize, inert: collapsed },
    collapsed,
    expand,
    toggle: () => collapsed ? expand() : ref.current?.collapse(),
  }
}

function Workspace({ pad }: { pad: Pad }) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const save = useSaveFile(pad.id)
  const run = useRunPad(pad.id)
  const renameFile = useRenameFile(pad.id)
  const deleteFile = useDeleteFile(pad.id)
  const runtime = runtimes.find((r) => r.id === pad.runtime)
  const isStatic = pad.runtime === "static"
  const router = useRouter()
  const deploy = useDeployPad(pad.id)
  const isMobile = useIsMobile()
  const explorerPanel = useWorkspacePanel()
  const consolePanel = useWorkspacePanel()
  const previewPanel = useWorkspacePanel()
  const showOutput = consolePanel.expand
  const showExplorer = explorerPanel.expand
  const [view, setView] = React.useState<"code" | "output" | "preview">("code")
  const [outputMode, setOutputMode] = React.useState<"run" | "terminal">("run")
  const [adding, setAdding] = React.useState(false)

  // Working buffers for every file.
  const [buffers, setBuffers] = React.useState<Record<string, Buffer>>(() =>
    Object.fromEntries(pad.files.map((f) => [f.path, { value: f.content, saved: f.content }]))
  )
  const buffersRef = React.useRef(buffers)
  buffersRef.current = buffers
  const [tabs, setTabs] = React.useState<string[]>(pad.entry ? [pad.entry] : [])
  const [active, setActive] = React.useState<string | null>(pad.entry || null)
  const [saveState, setSaveState] = React.useState<SaveState>({ status: "idle" })
  const [runId, setRunId] = React.useState<string | null>(null)
  const stopRun = useStopRunPad(pad.id, runId)
  const logs = useRunLogs(runId)

  const [termId, setTermId] = React.useState<string | null>(null)
  const [termInput, setTermInput] = React.useState("")
  const [termClearedN, setTermClearedN] = React.useState(0)
  const [termHistory, setTermHistory] = React.useState<string[]>([])
  const termOutput = useTerminalOutput(pad.id, termId)
  const termSessionActive = termId != null && (termOutput.data?.active ?? true)
  const termCommand = useTerminalCommand(pad.id, termId, termSessionActive)
  const termInputRef = React.useRef<HTMLInputElement>(null)

  const terminalLines: TerminalOutputLine[] = React.useMemo(
    () => (termOutput.data?.lines ?? []).filter((l) => l.n > termClearedN),
    [termOutput.data, termClearedN]
  )

  // Clean up any active terminal session on workspace unmount.
  const termIdRef = React.useRef(termId)
  termIdRef.current = termId
  React.useEffect(() => {
    return () => {
      if (termIdRef.current) void closeTerminalSession(termIdRef.current)
    }
  }, [])

  const dirty = Object.entries(buffers).filter(([, b]) => b.value !== b.saved).map(([path]) => path)
  const runActive = runId != null && !logs.data?.done

  // ── Saving ──────────────────────────────────────────────────────────────────
  const saveRef = React.useRef(save.mutateAsync)
  saveRef.current = save.mutateAsync
  const timers = React.useRef<Record<string, number>>({})

  const pendingSaves = React.useRef(new Map<string, Promise<boolean>>())
  const persist = React.useCallback((path: string) => {
    window.clearTimeout(timers.current[path])
    const pending = pendingSaves.current
    const saveFile = (pending.get(path) ?? Promise.resolve(true)).then(async () => {
      const buffer = buffersRef.current[path]
      if (!buffer || buffer.value === buffer.saved) return true
      const content = buffer.value
      setSaveState({ status: "saving" })
      try {
        await saveRef.current({ path, content })
        setBuffers((prev) => (prev[path] ? { ...prev, [path]: { ...prev[path], saved: content } } : prev))
        setSaveState({ status: "saved", at: Date.now() })
        return true
      } catch (caught) {
        setSaveState({ status: "error", error: errorMessage(caught) })
        return false
      }
    }).finally(() => {
      if (pending.get(path) === saveFile) pending.delete(path)
    })
    pending.set(path, saveFile)
    return saveFile
  }, [])

  const saveAll = React.useCallback(async () => {
    const saved = await Promise.all(Object.keys(buffersRef.current).map(persist))
    return saved.every(Boolean)
  }, [persist])

  const edit = (path: string, value: string) => {
    setBuffers((prev) => ({ ...prev, [path]: { saved: prev[path]?.saved ?? "", value } }))
    window.clearTimeout(timers.current[path])
    timers.current[path] = window.setTimeout(() => void persist(path), AUTOSAVE_MS)
  }

  // Warn before closing with unsaved edits.
  React.useEffect(() => {
    if (dirty.length === 0) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => window.removeEventListener("beforeunload", onBeforeUnload)
  }, [dirty.length])

  // ── Running & Terminal ──────────────────────────────────────────────────────
  const [previewKey, setPreviewKey] = React.useState(0)
  const startRun = React.useCallback(async () => {
    if (!(await saveAll())) {
      notify.error("Save your changes before continuing.")
      return
    }
    try {
      const { id } = await run.mutateAsync()
      setRunId(id)
      showOutput()
      setOutputMode("run")
      setPreviewKey((k) => k + 1)
      setView((current) => (current === "code" ? "output" : current))
    } catch (caught) {
      notify.error(caught, { title: "Couldn't start the run" })
    }
  }, [saveAll, run, showOutput])

  const startTerminalCommand = React.useCallback(
    async (explicitCommand?: string) => {
      const command = (explicitCommand ?? termInput).trim()
      if (!command || termCommand.isPending) return
      if (!explicitCommand) setTermInput("")
      setTermHistory((prev) => (prev[0] === command ? prev : [command, ...prev].slice(0, 30)))
      try {
        const { id } = await termCommand.mutateAsync(command)
        if (id !== termId) {
          setTermClearedN(0)
          setTermId(id)
        }
        setOutputMode("terminal")
        setView("output")
      } catch (caught) {
        notify.error(caught, { title: "Couldn't run terminal command" })
      }
    },
    [termInput, termCommand, termId]
  )

  const handleCloseTerminal = React.useCallback(async () => {
    if (!termId) return
    const id = termId
    setTermId(null)
    setTermClearedN(0)
    await closeTerminalSession(id)
  }, [termId])

  // ── Deploying ───────────────────────────────────────────────────────────────
  const startDeploy = React.useCallback(async () => {
    let result: Awaited<ReturnType<typeof deploy.mutateAsync>> | undefined
    const first = !pad.projectId
    const confirmed = await confirm({
      title: first ? `Deploy ${pad.name}?` : `Deploy the latest ${pad.name}?`,
      description: first
        ? `Creates a project called ${pad.name} from this pad and starts its first deployment.`
        : "Builds what's saved now. The live version keeps serving until the new one is running.",
      details: (
        <span className="grid gap-1">
          <span className="font-mono">https://{pad.name}.{siteConfig.deployDomain}</span>
          <span className="text-xs text-muted-foreground">
            {runtime?.name ?? pad.runtime} · {pad.files.length} {pad.files.length === 1 ? "file" : "files"}
          </span>
        </span>
      ),
      confirmLabel: "Deploy",
      icon: "rocket",
      action: async () => {
        if (!await saveAll()) throw new Error("Some files could not be saved. Try deploying again.")
        result = await deploy.mutateAsync()
      },
    })
    if (!confirmed || !result) return
    notify.success(first ? `${pad.name} is deploying` : "New deployment started", { description: "Follow the build on its page." })
    router.push(deploymentHref(result.deployment))
  }, [saveAll, confirm, deploy, pad.projectId, pad.name, pad.files.length, runtime?.name, pad.runtime, router])

  // ⌘S / ⌘↵ shortcuts across workspace + editor.
  const startRunRef = React.useRef(startRun)
  startRunRef.current = startRun
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey)) return
      if (event.key.toLowerCase() === "s") {
        event.preventDefault()
        void saveAll()
      } else if (event.key === "Enter") {
        event.preventDefault()
        void startRunRef.current()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [saveAll])

  const onEditorMount = (editor: CodeEditorHandle, monaco: Parameters<NonNullable<React.ComponentProps<typeof CodeEditor>["onMount"]>>[1]) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveAll())
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => void startRunRef.current())
    editor.focus()
  }

  // ── Files and tabs ──────────────────────────────────────────────────────────
  const open = React.useCallback((path: string) => {
    setView("code")
    setTabs((prev) => (prev.includes(path) ? prev : [...prev, path]))
    setActive(path)
  }, [])

  const close = (path: string) => {
    void persist(path)
    setTabs((prev) => {
      const next = prev.filter((p) => p !== path)
      if (active === path) setActive(next[Math.max(0, prev.indexOf(path) - 1)] ?? null)
      return next
    })
  }

  const createFile = async (path: string, initialContent = "") => {
    if (pad.files.some((f) => f.path === path)) return `There's already a file called ${path}.`
    try {
      await saveRef.current({ path, content: initialContent })
      setBuffers((prev) => ({ ...prev, [path]: { value: initialContent, saved: initialContent } }))
      open(path)
      return null
    } catch (caught) {
      return errorMessage(caught)
    }
  }

  const duplicateFile = async (sourcePath: string) => {
    const content = buffersRef.current[sourcePath]?.value ?? pad.files.find((f) => f.path === sourcePath)?.content ?? ""
    const dot = sourcePath.lastIndexOf(".")
    const slash = sourcePath.lastIndexOf("/")
    const [base, ext] = dot > slash ? [sourcePath.slice(0, dot), sourcePath.slice(dot)] : [sourcePath, ""]
    const taken = new Set(pad.files.map((f) => f.path))
    let candidate = `${base}-copy${ext}`
    for (let n = 2; taken.has(candidate); n++) candidate = `${base}-copy-${n}${ext}`
    const problem = await createFile(candidate, content)
    if (problem) notify.error(new Error(problem), { title: "Couldn't duplicate file" })
    else notify.success(`Created ${candidate}`)
  }

  const downloadFile = (path: string) => {
    const content = buffersRef.current[path]?.value ?? pad.files.find((f) => f.path === path)?.content ?? ""
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = path.split("/").pop() || "file.txt"
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const importLocalFiles = async (fileList: FileList | File[]) => {
    const list = [...fileList]
    if (list.length === 0) return
    let imported = 0
    for (const file of list) {
      if (file.size > MAX_IMPORT_BYTES) {
        notify.error(new Error(`${file.name} exceeds the 1 MB file limit for CodePad.`))
        continue
      }
      const targetPath = file.name.replace(/\s+/g, "-")
      try {
        const text = await file.text()
        await saveRef.current({ path: targetPath, content: text })
        setBuffers((prev) => ({ ...prev, [targetPath]: { value: text, saved: text } }))
        open(targetPath)
        imported++
      } catch (caught) {
        notify.error(caught, { title: `Couldn't import ${file.name}` })
      }
    }
    if (imported > 0) notify.success(`Imported ${imported} ${imported === 1 ? "file" : "files"}`)
  }

  const rename = async (from: string, to: string) => {
    if (from === to) return null
    if (!(await persist(from))) return "Save failed. Retry before renaming this file."
    try {
      await renameFile.mutateAsync({ from, to })
      setBuffers((prev) => {
        const { [from]: moved, ...rest } = prev
        return moved ? { ...rest, [to]: moved } : rest
      })
      setTabs((prev) => prev.map((p) => (p === from ? to : p)))
      setActive((current) => (current === from ? to : current))
      return null
    } catch (caught) {
      return errorMessage(caught)
    }
  }

  const remove = (path: string) =>
    void confirm({
      title: `Delete ${path}?`,
      description: "The file is removed from this pad. This can't be undone.",
      confirmLabel: "Delete file",
      tone: "destructive",
      action: async () => {
        window.clearTimeout(timers.current[path])
        await deleteFile.mutateAsync(path)
        setBuffers(({ [path]: _gone, ...rest }) => rest)
        setTabs((prev) => prev.filter((p) => p !== path))
        setActive((current) => (current === path ? null : current))
      },
    })

  // ── Preview (static sites) ──────────────────────────────────────────────────
  const [previewDoc, setPreviewDoc] = React.useState<string | null>(() =>
    isStatic ? buildStaticPreview(pad.entry, (p) => buffers[p]?.value) : null
  )
  React.useEffect(() => {
    if (!isStatic) return
    const id = window.setTimeout(() => setPreviewDoc(buildStaticPreview(pad.entry, (p) => buffers[p]?.value)), PREVIEW_MS)
    return () => window.clearTimeout(id)
  }, [isStatic, pad.entry, buffers])

  const mod = isMac() ? "⌘" : "Ctrl"

  // ── ⌘K commands ─────────────────────────────────────────────────────────────
  const latest = React.useRef({ saveAll, startDeploy, open })
  latest.current = { saveAll, startDeploy, open }
  const filesKey = pad.files.map((f) => f.path).join("\n")
  const commands = React.useMemo<CommandSource>(() => {
    const group = pad.name
    const files = filesKey ? filesKey.split("\n") : []
    return {
      commands: [
        { id: "pad-run", label: `Run ${pad.name}`, group, kind: "action", icon: "play", shortcut: ["mod", "↵"], keywords: ["execute", "start"], perform: () => void startRunRef.current() },
        { id: "pad-save", label: "Save all files", group, kind: "action", icon: "save", shortcut: ["mod", "S"], perform: () => void latest.current.saveAll() },
        { id: "pad-deploy", label: pad.projectId ? `Deploy the latest ${pad.name}` : `Deploy ${pad.name}`, group, kind: "action", icon: "rocket", keywords: ["ship", "publish", "live"], perform: () => void latest.current.startDeploy() },
        { id: "pad-new-file", label: "New file", group, kind: "action", icon: "plus", keywords: ["create", "add"], perform: () => { showExplorer(); setAdding(true) } },
        { id: "pad-go-to-file", label: "Go to file…", group, kind: "action", icon: "file-code", keywords: ["open", "switch"], page: "pad-files" },
        ...(pad.projectId
          ? [{ id: "pad-project", label: "Open the deployed project", group, kind: "action" as const, icon: "folder" as const, href: `/dashboard/projects/${pad.projectId}` }]
          : []),
      ],
      pages: [
        {
          id: "pad-files",
          title: "Go to file",
          placeholder: "Search this pad's files…",
          commands: files.map((path) => ({ id: `pad-file:${path}`, label: path, group: "Files", kind: "action" as const, icon: iconFor(path), perform: () => latest.current.open(path) })),
        },
      ],
    }
  }, [pad.name, pad.projectId, filesKey, showExplorer])
  useRegisterCommands("codepad-editor", commands)

  const filesPanel = (
    <FilesPanel
      files={pad.files.map((f) => f.path)}
      entry={pad.entry}
      active={active}
      dirty={dirty}
      onOpen={open}
      onCreate={createFile}
      onDuplicate={duplicateFile}
      onDownload={downloadFile}
      onImportFiles={(f) => void importLocalFiles(f)}
      onRename={rename}
      onDelete={remove}
      adding={adding}
      onAddingChange={setAdding}
    />
  )

  const output = (
    <OutputPanel
      runId={runId}
      logs={logs.data}
      loading={runId != null && logs.isPending}
      runtime={pad.runtime}
      mod={mod}
      onRun={() => void startRun()}
      runPending={run.isPending}
      entry={pad.entry}
      terminalLines={terminalLines}
      terminalActive={termSessionActive}
      terminalExited={!termSessionActive && termId != null}
      terminalExitCode={termOutput.data?.exitCode ?? null}
      terminalSending={termCommand.isPending}
      termInputRef={termInputRef}
      mode={outputMode}
      onModeChange={setOutputMode}
      termInput={termInput}
      setTermInput={setTermInput}
      termHistory={termHistory}
      onRunTerminalCommand={(cmd) => void startTerminalCommand(cmd)}
      onClearTerminal={() => setTermClearedN(termOutput.data?.lines.at(-1)?.n ?? termClearedN)}
      onCloseTerminal={() => void handleCloseTerminal()}
      onClearRun={() => setRunId(null)}
      onStopRun={() => void stopRun.mutate(undefined, { onError: (error) => notify.error(error, { title: "Couldn't stop the run" }) })}
      stopPending={stopRun.isPending}
    />
  )

  const preview = <PreviewPanel doc={previewDoc} reloadKey={previewKey} onReload={() => setPreviewKey((k) => k + 1)} />

  const activeBuffer = active ? buffers[active] : undefined
  const activeStats = React.useMemo(() => {
    if (!activeBuffer) return null
    const lines = activeBuffer.value.split("\n").length
    return { lines, chars: activeBuffer.value.length }
  }, [activeBuffer])

  const editorFor = (readOnly: boolean) =>
    active && activeBuffer ? (
      <div className="@container flex min-h-0 flex-1 flex-col">
        <CodeEditor
          key={active}
          modelPath={`${pad.id}/${active}`}
          filePath={active}
          value={activeBuffer.value}
          onChange={(value) => edit(active, value)}
          onMount={readOnly ? undefined : onEditorMount}
          readOnly={readOnly}
          className="flex-1"
        />
        {!readOnly && activeStats && (
          <div className="surface-band flex h-7 shrink-0 items-center justify-between gap-3 border-t border-border/60 px-3 text-xs text-muted-foreground">
            <div className="flex items-center gap-2.5 truncate">
              <span className="truncate">{active}</span>
              {active === pad.entry && (
                <span className="rounded bg-brand/12 px-1.5 py-px font-sans text-[0.625rem] font-medium text-brand-ink">entry</span>
              )}
              <span>{languageOf(active)}</span>
            </div>
            <div className="flex shrink-0 items-center gap-3 tabular-nums">
              <span>{activeStats.lines} {activeStats.lines === 1 ? "line" : "lines"}</span>
              <span className="hidden @min-[350px]:inline">{activeStats.chars.toLocaleString()} chars</span>
              <span className="hidden text-muted-foreground @min-[610px]:inline">{mod}S save · {mod}↵ run · {mod}K palette</span>
            </div>
          </div>
        )}
      </div>
    ) : (
      <div className="grid flex-1 place-items-center p-6 text-center text-sm text-muted-foreground">
        <button type="button" className="flex items-center gap-2 hover:text-foreground" onClick={showExplorer}>
          <Icon name="folder" /> Open a file in the explorer
        </button>
      </div>
    )

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-0 min-w-0 flex-col bg-app-panel">
      {/* Top IDE bar */}
      <div className="flex h-14 shrink-0 items-center gap-1 px-2 sm:gap-2 sm:px-3">
        <Link href="/dashboard/codepad" aria-label="All pads" className={buttonVariants({ variant: "ghost", size: "icon-sm" })}>
          <Icon name="arrow-left" />
        </Link>
        <span className="surface-raised hidden size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground sm:flex">
          <Icon name={runtime?.icon ?? "code"} size="xs" />
        </span>
        <PadName pad={pad} />
        <span className="hidden text-xs text-muted-foreground xl:inline">
          {runtime?.name ?? pad.runtime}
        </span>
        {pad.projectId && (
          <Link
            href={`/dashboard/projects/${pad.projectId}`}
            title="Open deployed project"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg p-1 text-xs font-medium text-success hover:bg-success/10"
          >
            <span className="sr-only lg:not-sr-only">Deployed project</span> <Icon name="arrow-up-right" size="xs" />
          </Link>
        )}
        <Link
          href={`/dashboard/codepad/${pad.id}/metrics`}
          title="Metrics"
          className="inline-flex shrink-0 items-center gap-1 rounded-lg p-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Icon name="cpu" size="sm" /> <span className="sr-only xl:not-sr-only">Metrics</span>
        </Link>
        <SaveStatus state={saveState} dirty={dirty.length} onSave={() => void saveAll()} />
        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          <div role="group" aria-label="Workspace panels" className="surface-sunken mr-1 hidden items-center gap-0.5 rounded-xl p-1 md:flex">
            {[
              { label: "Files", icon: "folder" as const, panel: explorerPanel },
              { label: "Output", icon: "terminal" as const, panel: consolePanel },
              ...(isStatic ? [{ label: "Preview", icon: "monitor" as const, panel: previewPanel }] : []),
            ].map(({ label, icon, panel }) => (
              <button
                key={label}
                type="button"
                title={`${panel.collapsed ? "Show" : "Hide"} ${label.toLowerCase()}`}
                aria-label={label}
                aria-pressed={!panel.collapsed}
                onClick={panel.toggle}
                className={cn(
                  "flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  panel.collapsed ? "text-muted-foreground hover:text-foreground" : "surface-raised text-foreground"
                )}
              >
                <Icon name={icon} size="xs" />
                <span className="hidden min-[1250px]:inline">{label}</span>
              </button>
            ))}
          </div>
          {runActive ? (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void stopRun.mutate(undefined, { onError: (error) => notify.error(error, { title: "Couldn't stop the run" }) })}
              loading={stopRun.isPending}
              disabled={stopRun.isPending}
            >
              <Icon name="circle-alert" /> Stop
            </Button>
          ) : (
            <Button variant="outline" size="sm" className="max-[400px]:px-2.5" onClick={() => void startRun()} loading={run.isPending}>
              {!run.isPending && <Icon name="play" />}
              <span className="max-[380px]:sr-only">{runId ? "Re-run" : "Run"}</span>
              <kbd className="ml-1 hidden rounded border border-border/70 px-1 font-mono text-[0.625rem] text-muted-foreground lg:inline">{mod}↵</kbd>
            </Button>
          )}
          <Button
            variant="ghost"
            className="hidden min-[880px]:inline-flex"
            title="Open terminal"
            aria-label="Open terminal"
            size="sm"
            onClick={() => {
              showOutput()
              setOutputMode("terminal")
              setView("output")
              window.setTimeout(() => termInputRef.current?.focus(), 50)
            }}
          >
            <Icon name="terminal" />
            <span className="hidden lg:inline">Terminal</span>
          </Button>
          <Button size="sm" className="max-[400px]:px-3" onClick={() => void startDeploy()} loading={deploy.isPending}>
            {!deploy.isPending && <Icon name="rocket" />}
            Deploy
          </Button>
        </div>
      </div>

      {isMobile ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-xl border border-border/70 bg-card">
          <div className="surface-band flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-2 py-2">
            <Segmented
              label="View"
              size="sm"
              value={view}
              onChange={setView}
              options={[
                { value: "code", label: "Code" },
                { value: "output", label: "Output" },
                ...(isStatic ? [{ value: "preview" as const, label: "Preview" }] : []),
              ]}
            />
            <SaveStatus state={saveState} dirty={dirty.length} onSave={() => void saveAll()} always />
          </div>
          {view === "code" && (
            <div className="flex min-h-0 flex-1 flex-col bg-card">
              <Tabs tabs={pad.files.map((f) => f.path)} active={active} dirty={dirty} onSelect={open} />
              {editorFor(true)}
              <p className="border-t border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                Read-only on mobile. Open on desktop to edit.
              </p>
            </div>
          )}
          {view === "output" && <div className="min-h-0 flex-1">{output}</div>}
          {view === "preview" && isStatic && <div className="min-h-0 flex-1">{preview}</div>}
        </div>
      ) : (
        <div className="min-h-0 flex-1 px-2 pb-2">
          <ResizablePanelGroup orientation="horizontal">
            <ResizablePanel id="files" {...explorerPanel.props} defaultSize="18%" minSize={172} maxSize="34%">
              {filesPanel}
            </ResizablePanel>
            <ResizableHandle className={handleClass} />
            <ResizablePanel id="main" defaultSize={isStatic ? "47%" : "82%"} minSize={275}>
              <ResizablePanelGroup orientation="vertical">
                <ResizablePanel id="editor" defaultSize="66%" minSize="25%">
                  <div className={panelClass}>
                    <Tabs
                      tabs={tabs}
                      active={active}
                      dirty={dirty}
                      onSelect={setActive}
                      onClose={close}
                      onCopyActive={
                        activeBuffer
                          ? () => {
                              void navigator.clipboard
                                .writeText(activeBuffer.value)
                                .then(() => notify.success("File copied"))
                                .catch(() => {})
                            }
                          : undefined
                      }
                      onDownloadActive={active ? () => downloadFile(active) : undefined}
                    />
                    {editorFor(false)}
                  </div>
                </ResizablePanel>
                <ResizableHandle className={handleClass} />
                <ResizablePanel id="output" {...consolePanel.props} defaultSize="34%" minSize={160}>
                  {output}
                </ResizablePanel>
              </ResizablePanelGroup>
            </ResizablePanel>
            {isStatic && (
              <>
                <ResizableHandle className={handleClass} />
                <ResizablePanel id="preview" {...previewPanel.props} defaultSize="35%" minSize={196}>
                  {preview}
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        </div>
      )}
    </div>
  )
}

/** In-place editable pad name. */
function PadName({ pad }: { pad: Pad }) {
  const rename = useRenamePad(pad.id)
  const [editing, setEditing] = React.useState(false)
  const [value, setValue] = React.useState(pad.name)
  const [error, setError] = React.useState<string | null>(null)

  const submit = async () => {
    const next = value.trim()
    if (!next || next === pad.name) return setEditing(false)
    const valid = projectNameSchema.safeParse(next)
    if (!valid.success) return setError(valid.error.issues[0]?.message ?? "Not a valid name")
    try {
      await rename.mutateAsync(next)
      setEditing(false)
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => {
          setValue(pad.name)
          setError(null)
          setEditing(true)
        }}
        title="Click to rename pad"
        className="min-w-0 truncate rounded-lg px-1 py-1 text-sm font-semibold outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {pad.name}
      </button>
    )
  }
  return (
    <span className="relative min-w-0">
      <input
        autoFocus
        value={value}
        spellCheck={false}
        aria-label="Pad name"
        aria-invalid={error ? true : undefined}
        disabled={rename.isPending}
        onChange={(e) => {
          setValue(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit()
          if (e.key === "Escape") setEditing(false)
        }}
        onBlur={() => void submit()}
        className="surface-sunken h-7 w-44 max-w-full rounded-lg px-2.5 font-mono text-sm outline-none focus:ring-2 focus:ring-ring/50 aria-invalid:ring-2 aria-invalid:ring-destructive/50 sm:w-56"
      />
      {error && <span className="absolute top-full left-0 z-20 mt-1 w-64 rounded-lg bg-popover px-2.5 py-1.5 text-xs text-destructive ring-1 ring-border">{error}</span>}
    </span>
  )
}

function SaveStatus({ state, dirty, onSave, always = false }: { state: SaveState; dirty: number; onSave: () => void; always?: boolean }) {
  const [, tick] = React.useReducer((n: number) => n + 1, 0)
  React.useEffect(() => {
    const id = window.setInterval(tick, 15_000)
    return () => window.clearInterval(id)
  }, [])
  const seconds = state.at ? Math.round((Date.now() - state.at) / 1000) : null
  const ago = seconds == null ? "" : seconds < 45 ? "just now" : `${Math.round(seconds / 60)}m ago`

  let content: React.ReactNode
  if (state.status === "error") {
    content = (
      <span className="flex items-center gap-1.5 text-destructive">
        <Icon name="circle-alert" size="xs" />
        <span className="hidden sm:inline">Save failed</span>
        <button type="button" onClick={onSave} className="underline underline-offset-2 hover:no-underline">
          Retry
        </button>
      </span>
    )
  } else if (state.status === "saving") {
    content = (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <Icon name="loader" size="xs" className="animate-spin" /> Saving…
      </span>
    )
  } else if (dirty > 0) {
    content = (
      <button type="button" onClick={onSave} className="flex items-center gap-1.5 text-brand-ink underline-offset-2 hover:underline">
        <span className="size-1.5 rounded-full bg-current" />
        <span className="hidden sm:inline">{dirty} unsaved ·</span> Save
      </button>
    )
  } else if (state.status === "saved") {
    content = (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <Icon name="check" size="xs" className="text-success" /> Saved<span className="hidden lg:inline">· {ago}</span>
      </span>
    )
  } else {
    content = <span className="text-muted-foreground">Saved</span>
  }
  return (
    <span role="status" aria-live="polite" className={cn("text-xs whitespace-nowrap", always ? "inline-flex" : "hidden md:inline-flex")}>
      {content}
    </span>
  )
}

function Tabs({
  tabs,
  active,
  dirty,
  onSelect,
  onClose,
  onCopyActive,
  onDownloadActive,
}: {
  tabs: string[]
  active: string | null
  dirty: string[]
  onSelect: (path: string) => void
  onClose?: (path: string) => void
  onCopyActive?: () => void
  onDownloadActive?: () => void
}) {
  const selectedTab = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    selectedTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [active])

  return (
    <div className="surface-band flex h-11 shrink-0 items-stretch border-b border-border/60">
      <div role="tablist" aria-label="Open files" className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        {tabs.map((path) => {
          const selected = path === active
          const changed = dirty.includes(path)
          return (
            <div
              key={path}
              onAuxClick={(e) => {
                if (e.button === 1 && onClose) {
                  e.preventDefault()
                  onClose(path)
                }
              }}
              className={cn(
                "group/tab relative flex shrink-0 items-center border-r border-border/50 text-xs",
                selected ? "bg-card font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {selected && <span aria-hidden className="metal-brand absolute inset-x-0 top-0 h-0.5" />}
              <button
                type="button"
                role="tab"
                ref={selected ? selectedTab : undefined}
                aria-selected={selected}
                onClick={() => onSelect(path)}
                title={path}
                className="flex h-full items-center gap-1.5 pr-1.5 pl-3 font-mono outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
              >
                <Icon name={iconFor(path)} size="xs" className={selected ? "text-brand-ink" : "opacity-65"} />
                {path.split("/").pop()}
              </button>
              {onClose ? (
                <button
                  type="button"
                  aria-label={`Close ${path}${changed ? " (unsaved changes)" : ""}`}
                  onClick={() => onClose(path)}
                  className="mr-1.5 grid size-5 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {changed ? (
                    <>
                      <span aria-hidden className="size-1.5 rounded-full bg-brand group-hover/tab:hidden" />
                      <Icon name="x" size="xs" className="hidden group-hover/tab:block" />
                    </>
                  ) : (
                    <Icon name="x" size="xs" className={cn(!selected && "opacity-0 group-hover/tab:opacity-100")} />
                  )}
                </button>
              ) : (
                <span className="w-2" aria-hidden />
              )}
            </div>
          )
        })}
      </div>
      {(onCopyActive || onDownloadActive) && (
        <div className="hidden shrink-0 items-center gap-0.5 border-l border-border/60 px-1.5 sm:flex">
          {onCopyActive && (
            <Button variant="ghost" size="icon-xs" title="Copy file contents" aria-label="Copy file contents" onClick={onCopyActive}>
              <Icon name="copy" size="xs" />
            </Button>
          )}
          {onDownloadActive && (
            <Button variant="ghost" size="icon-xs" title="Download file" aria-label="Download file" onClick={onDownloadActive}>
              <Icon name="download" size="xs" />
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

function FilesPanel({
  files,
  entry,
  active,
  dirty,
  onOpen,
  onCreate,
  onDuplicate,
  onDownload,
  onImportFiles,
  onRename,
  onDelete,
  adding,
  onAddingChange: setAdding,
}: {
  adding: boolean
  onAddingChange: (adding: boolean) => void
  files: string[]
  entry: string
  active: string | null
  dirty: string[]
  onOpen: (path: string) => void
  onCreate: (path: string) => Promise<string | null>
  onDuplicate: (path: string) => void
  onDownload: (path: string) => void
  onImportFiles: (files: FileList | File[]) => void
  onRename: (from: string, to: string) => Promise<string | null>
  onDelete: (path: string) => void
}) {
  const [renaming, setRenaming] = React.useState<string | null>(null)
  const [filter, setFilter] = React.useState("")
  const [dragging, setDragging] = React.useState(false)
  const importRef = React.useRef<HTMLInputElement>(null)

  const shownFiles = React.useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? files.filter((f) => f.toLowerCase().includes(q)) : files
  }, [files, filter])

  return (
    <div
      className={cn(panelClass, "relative")}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return
        e.preventDefault()
        setDragging(false)
        onImportFiles(e.dataTransfer.files)
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-1 z-20 grid place-items-center rounded-xl border-2 border-dashed border-brand/60 bg-brand/8 text-center text-xs font-medium text-brand-ink">
          Drop files to add to pad
        </div>
      )}
      <div className="surface-band flex h-11 shrink-0 items-center justify-between border-b border-border/60 pr-1.5 pl-3">
        <span className="flex items-center gap-2 text-sm font-medium">
          Explorer <span className="text-xs text-muted-foreground">{files.length}</span>
        </span>
        <div className="flex items-center gap-0.5">
          <Button variant="ghost" size="icon-xs" title="Import local files" aria-label="Import files" onClick={() => importRef.current?.click()}>
            <Icon name="upload" size="xs" />
          </Button>
          <Button variant="ghost" size="icon-xs" title="New file" aria-label="New file" onClick={() => { setFilter(""); setAdding(true) }}>
            <Icon name="plus" />
          </Button>
        </div>
      </div>
      <input
        ref={importRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) onImportFiles(e.target.files)
          e.target.value = ""
        }}
      />

      <div className="surface-sunken mx-2 mt-2.5 flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-muted-foreground focus-within:ring-1 focus-within:ring-ring">
        <Icon name="search" size="xs" />
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") setFilter("") }}
          placeholder="Find a file"
          aria-label="Filter files"
          className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
        {filter && (
          <button type="button" aria-label="Clear filter" onClick={() => setFilter("")}>
            <Icon name="x" size="xs" />
          </button>
        )}
      </div>

      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto py-2" aria-label="Files">
        {shownFiles.length === 0 && !adding && (
          <li className="px-3 py-6 text-center text-xs text-muted-foreground">
            {filter ? "No matching files" : "Create a file or drop one here."}
          </li>
        )}
        {shownFiles.map((path) =>
          renaming === path ? (
            <li key={path} className="px-1.5">
              <FileNameInput initial={path} onDone={() => setRenaming(null)} onSubmit={(next) => onRename(path, next)} />
            </li>
          ) : (
            <li key={path} className="group/file relative px-1.5">
              <button
                type="button"
                onClick={() => onOpen(path)}
                title={path}
                aria-current={path === active ? "true" : undefined}
                className={cn(
                  "flex h-8 w-full items-center gap-2 rounded-lg pr-8 pl-2.5 text-left text-[0.8125rem] outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  path === active ? "bg-brand/10 font-medium text-brand-ink" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                )}
              >
                <Icon name={iconFor(path)} size="xs" className="shrink-0 opacity-70" />
                <span className="truncate">
                  {path.includes("/") && <span className="text-muted-foreground/60">{path.slice(0, path.lastIndexOf("/") + 1)}</span>}
                  {path.split("/").pop()}
                </span>
                {path === entry && <span className="ml-auto shrink-0 text-[0.6875rem] text-muted-foreground">entry</span>}
                {dirty.includes(path) && <span aria-label="unsaved" className="size-1.5 shrink-0 rounded-full bg-brand" />}
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Actions for ${path}`}
                      className="absolute top-1/2 right-2 -translate-y-1/2 opacity-50 group-hover/file:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
                    />
                  }
                >
                  <Icon name="more" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem onClick={() => setRenaming(path)}>
                    <Icon name="feather" /> Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onDuplicate(path)}>
                    <Icon name="copy" /> Duplicate
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onDownload(path)}>
                    <Icon name="download" /> Download
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={() => onDelete(path)}>
                    <Icon name="trash" /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          )
        )}
        {adding && (
          <li className="px-1.5">
            <FileNameInput initial="" placeholder="new-file.js" onDone={() => setAdding(false)} onSubmit={onCreate} />
          </li>
        )}
      </ul>
      <button
        type="button"
        onClick={() => importRef.current?.click()}
        className="workspace-grid m-2 flex shrink-0 flex-col items-center gap-1.5 rounded-lg border border-dashed border-border py-4 text-xs text-muted-foreground hover:border-brand/50 hover:text-foreground [@media(max-height:580px)]:hidden"
      >
        <Icon name="upload" size="sm" />
        Drop files or browse
      </button>
    </div>
  )
}

function FileNameInput({
  initial,
  placeholder,
  onSubmit,
  onDone,
}: {
  initial: string
  placeholder?: string
  onSubmit: (path: string) => Promise<string | null>
  onDone: () => void
}) {
  const [value, setValue] = React.useState(initial)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const submit = async () => {
    const path = value.trim().replace(/^\/+/, "")
    if (!path || path === initial) return onDone()
    if (/\s/.test(path) || path.endsWith("/")) return setError("No spaces, and end with a file name.")
    setBusy(true)
    const problem = await onSubmit(path)
    setBusy(false)
    if (problem) setError(problem)
    else onDone()
  }
  return (
    <div className="py-0.5">
      <input
        autoFocus
        value={value}
        placeholder={placeholder}
        disabled={busy}
        spellCheck={false}
        aria-label={initial ? `New name for ${initial}` : "New file name"}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          setValue(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit()
          if (e.key === "Escape") onDone()
        }}
        onBlur={() => !error && void submit()}
        className="surface-sunken h-7 w-full rounded-md px-2 font-mono text-xs outline-none focus:ring-2 focus:ring-ring/50 aria-invalid:ring-2 aria-invalid:ring-destructive/50"
      />
      {error && <p className="px-1 pt-1 text-[0.6875rem] text-destructive">{error}</p>}
    </div>
  )
}

function iconFor(path: string) {
  const ext = path.split(".").pop()?.toLowerCase()
  if (ext === "html" || ext === "htm") return "layout" as const
  if (ext === "css") return "sparkles" as const
  if (ext === "json") return "braces" as const
  if (ext === "md" || ext === "txt") return "file-text" as const
  return "file-code" as const
}

function OutputPanel({
  runId,
  logs,
  loading,
  runtime,
  mod,
  onRun,
  runPending,
  entry,
  terminalLines,
  terminalActive,
  terminalExited,
  terminalExitCode,
  terminalSending,
  termInputRef,
  mode,
  onModeChange,
  termInput,
  setTermInput,
  termHistory,
  onRunTerminalCommand,
  onClearTerminal,
  onCloseTerminal,
  onClearRun,
  onStopRun,
  stopPending,
}: {
  runId: string | null
  logs: ReturnType<typeof useRunLogs>["data"]
  loading: boolean
  runtime: string
  mod: string
  onRun: () => void
  runPending: boolean
  entry: string
  terminalLines: TerminalOutputLine[]
  terminalActive: boolean
  terminalExited: boolean
  terminalExitCode: number | null
  terminalSending: boolean
  termInputRef: React.RefObject<HTMLInputElement | null>
  mode: "run" | "terminal"
  onModeChange: (mode: "run" | "terminal") => void
  termInput: string
  setTermInput: (v: string) => void
  termHistory: string[]
  onRunTerminalCommand: (command?: string) => void
  onClearTerminal: () => void
  onCloseTerminal: () => void
  onClearRun: () => void
  onStopRun?: () => void
  stopPending?: boolean
}) {
  const lines: LogLine[] = React.useMemo(() => logs?.lines.map((l) => ({ n: l.n, at: l.at, text: l.text, stream: l.stream })) ?? [], [logs])
  const running = runId != null && !logs?.done
  const outcome = logs?.done ? (logs.exitCode === 0 ? "ok" : "failed") : null
  const termScrollRef = React.useRef<HTMLDivElement>(null)
  const historyIdxRef = React.useRef(-1)

  React.useEffect(() => {
    const el = termScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [terminalLines.length])

  const quickCommands = React.useMemo(() => {
    const base = ["ls -la"]
    if (runtime === "node") return ["npm install", "node " + (entry || "index.js"), ...base]
    if (runtime === "python") return ["python3 " + (entry || "main.py"), "pip list", ...base]
    return base
  }, [runtime, entry])

  return (
    <div className={cn(panelClass, "@container")}>
      <div className="surface-band flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/60 px-2 py-1 text-xs">
        <Segmented
          label="Output"
          size="sm"
          value={mode}
          onChange={onModeChange}
          options={[
            { value: "run", label: "Run output" },
            { value: "terminal", label: "Terminal" },
          ]}
        />

        {mode === "run" ? (
          <>
            {running && (
              <span className="flex items-center gap-1.5 text-brand-ink">
                <StatusDot tone="progress" motion="progress" size="sm" /> Running
              </span>
            )}
            {outcome === "ok" && (
              <span className="flex items-center gap-1.5 text-success">
                <StatusDot tone="success" size="sm" /> Finished<span className="hidden @min-[400px]:inline">· exit 0</span>
              </span>
            )}
            {outcome === "failed" && (
              <span className="flex items-center gap-1.5 text-destructive">
                <StatusDot tone="danger" size="sm" /> Failed · exit {logs?.exitCode}
              </span>
            )}
            <div className="ml-auto flex items-center gap-1">
              {running && onStopRun && (
                <Button variant="destructive" size="xs" onClick={onStopRun} loading={stopPending} disabled={stopPending}>
                  Stop
                </Button>
              )}
              {runId != null && !running && (
                <Button variant="ghost" size="xs" onClick={onClearRun}>
                  Clear
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            {terminalActive && (
              <span className="flex items-center gap-1.5 text-success">
                <StatusDot tone="success" size="sm" /> Connected
              </span>
            )}
            {terminalExited && (
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <StatusDot tone={terminalExitCode === 0 ? "success" : "danger"} size="sm" /> Exited ({terminalExitCode ?? "?"})
              </span>
            )}
            <div className="ml-auto flex items-center gap-1">
              {terminalLines.length > 0 && (
                <Button variant="ghost" size="xs" onClick={onClearTerminal}>
                  Clear
                </Button>
              )}
              {terminalActive && (
                <Button variant="ghost" size="xs" onClick={onCloseTerminal}>
                  End shell
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      {mode === "terminal" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div ref={termScrollRef} className="surface-sunken min-h-0 flex-1 space-y-1 overflow-y-auto p-3 font-mono text-xs text-muted-foreground">
            {terminalLines.length === 0 ? (
              <div className="grid gap-2.5">
                <p className="text-muted-foreground/80">
                  Choose a command or type your own.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {quickCommands.map((cmd) => (
                    <button
                      key={cmd}
                      type="button"
                      onClick={() => {
                        setTermInput(cmd)
                        historyIdxRef.current = -1
                        termInputRef.current?.focus()
                      }}
                      className="rounded-full border border-border/70 bg-card px-2.5 py-1 text-[0.6875rem] text-foreground transition-colors hover:border-brand/50 hover:text-brand-ink"
                    >
                      $ {cmd}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              terminalLines.map((l) => (
                <div
                  key={l.n}
                  className={cn("flex gap-2.5 break-all", l.stream === "stderr" ? "text-destructive" : "text-foreground")}
                >
                  <span className="w-6 shrink-0 text-right text-muted-foreground/45 tabular-nums select-none">{l.n}</span>
                  <span className="whitespace-pre-wrap">{l.text}</span>
                </div>
              ))
            )}
          </div>
          <div className="border-t border-border/60 bg-card p-2">
            <div className="surface-sunken flex items-center gap-2 rounded-lg border border-input pr-1 pl-3 focus-within:border-brand/60">
              <span className="font-mono text-xs text-brand-ink">$</span>
              <input
                ref={termInputRef}
                aria-label="Terminal command"
                value={termInput}
                onChange={(e) => {
                  setTermInput(e.target.value)
                  historyIdxRef.current = -1
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    historyIdxRef.current = -1
                    onRunTerminalCommand()
                  } else if (e.key === "ArrowUp" && termHistory.length > 0) {
                    e.preventDefault()
                    const nextIdx = Math.min(historyIdxRef.current + 1, termHistory.length - 1)
                    historyIdxRef.current = nextIdx
                    setTermInput(termHistory[nextIdx])
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault()
                    const nextIdx = Math.max(-1, historyIdxRef.current - 1)
                    historyIdxRef.current = nextIdx
                    setTermInput(nextIdx < 0 ? "" : termHistory[nextIdx])
                  }
                }}
                placeholder={terminalActive ? "Enter a command" : "Start a shell with a command"}
                spellCheck={false}
                autoComplete="off"
                className="h-9 min-w-0 flex-1 bg-transparent font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/65"
              />
              <Button
                type="button"
                size="xs"
                onClick={() => onRunTerminalCommand()}
                disabled={!termInput.trim() || terminalSending}
                loading={terminalSending}
              >
                Run
              </Button>
            </div>
          </div>
        </div>
      ) : runId == null ? (
        <div className="workspace-grid flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden p-2">
          <div aria-hidden className="flex items-center gap-3 text-brand-ink">
            <span className="h-1 w-9 bg-[repeating-linear-gradient(90deg,currentColor_0_4px,transparent_4px_7px)] opacity-50 motion-safe:animate-[cable-flow_2s_linear_infinite]" />
            <Icon name="terminal" />
            <span className="h-1 w-9 bg-[repeating-linear-gradient(90deg,currentColor_0_4px,transparent_4px_7px)] opacity-50 motion-safe:animate-[cable-flow_2s_linear_infinite_reverse]" />
          </div>
          <Button variant="secondary" size="sm" onClick={onRun} loading={runPending} className="max-w-full">
            <span className="truncate">Run {entry}</span>
            <kbd className="hidden text-xs text-muted-foreground md:inline">{mod}↵</kbd>
          </Button>
        </div>
      ) : (
        <LogViewer
          key={runId}
          lines={lines}
          live={running}
          liveLabel="Running"
          loading={loading}
          fileName="codepad-output"
          height="fill"
          className="min-h-0 flex-1 rounded-none border-0"
        />
      )}
    </div>
  )
}

type PreviewViewport = "full" | "tablet" | "mobile"

/** Static site preview with responsive viewport switcher and open-in-new-tab support. */
function PreviewPanel({ doc, reloadKey, onReload }: { doc: string | null; reloadKey: number; onReload: () => void }) {
  const [viewport, setViewport] = React.useState<PreviewViewport>("full")

  const stage = React.useRef<HTMLDivElement>(null)
  const [width, setWidth] = React.useState(0)
  React.useEffect(() => {
    if (!stage.current) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    observer.observe(stage.current)
    return () => observer.disconnect()
  }, [])
  const target = viewport === "tablet" ? 768 : viewport === "mobile" ? 375 : null
  const scale = target && width ? Math.min(1, width / target) : 1

  const openInTab = () => {
    if (!doc) return
    // Keep user code inside the same sandbox when opening a standalone preview.
    const frame = document.createElement("iframe")
    frame.setAttribute("sandbox", "allow-scripts allow-modals allow-forms")
    frame.title = "Preview"
    frame.srcdoc = doc
    frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0"
    const blob = new Blob(["<!doctype html><title>CodePad preview</title>", frame.outerHTML], { type: "text/html;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    window.open(url, "_blank", "noopener,noreferrer")
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  return (
    <div className={cn(panelClass, "@container")}>
      <div className="surface-band flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border/60 px-2 py-1.5">
        <span className="flex items-center gap-2 pl-1 text-xs font-medium">
          <StatusDot tone={doc ? "success" : "muted"} size="sm" /> Preview
          <span className="text-muted-foreground tabular-nums">{target ?? width}px</span>
        </span>
        <div className="flex flex-wrap items-center gap-0.5">
          <Segmented
            label="Preview viewport"
            className="@max-[235px]:[&>button]:px-1.5"
            size="sm"
            value={viewport}
            onChange={setViewport}
            options={[
              { value: "full", label: "Full" },
              { value: "tablet", label: "768" },
              { value: "mobile", label: "375" },
            ]}
          />
          {doc && (
            <Button variant="ghost" size="icon-xs" title="Open preview in new tab" aria-label="Open preview in new tab" onClick={openInTab}>
              <Icon name="external-link" size="xs" />
            </Button>
          )}
          <Button variant="ghost" size="icon-xs" title="Reload preview" aria-label="Reload preview" onClick={onReload}>
            <Icon name="refresh" />
          </Button>
        </div>
      </div>
      <div ref={stage} className={cn("flex min-h-0 flex-1 justify-center overflow-hidden", target && "workspace-grid p-2")}>
        {doc == null ? (
          <p className="self-center p-4 text-center text-sm text-muted-foreground">
            Add index.html to preview your site.
          </p>
        ) : (
          <div
            className={cn("relative h-full overflow-hidden bg-white", target && "rounded-lg shadow-sm")}
            style={{ width: target ? target * scale : "100%" }}
          >
            <iframe
              key={reloadKey}
              title="Preview"
              srcDoc={doc}
              sandbox="allow-scripts allow-modals allow-forms"
              className="absolute top-0 left-0 max-w-none origin-top-left border-0"
              style={{ width: target ?? "100%", height: `${100 / scale}%`, transform: `scale(${scale})` }}
            />
          </div>
        )}
      </div>
    </div>
  )
}

function WorkspaceSkeleton() {
  return (
    <div className="flex h-[calc(100svh-3.5rem)] flex-col" aria-busy="true">
      <div className="flex h-12 items-center gap-3 border-b border-border/60 px-3">
        <Skeleton className="size-7 rounded-lg" />
        <Skeleton className="h-4 w-40" />
      </div>
      <div className="grid flex-1 grid-cols-[18%_1fr] md:grid-cols-[18%_1fr_35%]">
        <div className="grid content-start gap-2 border-r border-border/60 p-3">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-4" />
          ))}
        </div>
        <div className="bg-card" />
        <div className="hidden border-l border-border/60 md:block" />
      </div>
    </div>
  )
}

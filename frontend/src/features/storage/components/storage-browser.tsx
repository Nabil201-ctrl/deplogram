"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"

import { cn } from "@/lib/utils"
import { formatBytes, formatRelativeTime } from "@/lib/format"
import { ApiError } from "@/lib/api-client"
import {
  defaultDirectionForSort,
  downloadStorageFile,
  kindMeta,
  kindOf,
  linkExpiries,
  matchesFilter,
  resolveShareUrl,
  sortItems,
  storageFilters,
  storageSorts,
  typeLabel,
  useCreateLink,
  useDeleteItems,
  useMoveItems,
  useSetPublic,
  useStorageList,
  useStorageSearch,
  type LinkExpiry,
  type SortDirection,
  type StorageFilter,
  type StorageItem,
  type StorageSort,
} from "@/features/storage/storage"
import { notify, useConfirm } from "@/components/feedback"
import { useStorage } from "@/features/storage/components/storage-context"
import { MoveDialog, NewFolderDialog, RenameDialog } from "@/features/storage/components/storage-dialogs"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { FilePreview, previewKindOf } from "@/features/storage/components/file-preview"
import { useRegisterCommands } from "@/components/command-palette/command-palette-provider"
import type { CommandSource } from "@/components/command-palette/types"
import { useIsMobile } from "@/hooks/use-mobile"
import { FolderMark, StorageStack } from "./storage-art"
import { StorageUsageBar } from "./storage-usage-bar"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"
import { useLocalPreference } from "@/hooks/use-local-preference"

/**
 * Storage browser: private workspace drive with URL-synced path, search, filter, sort, and
 * selected file; grid & list layouts; Shift+click range selection; internal drag-and-drop onto
 * folders/breadcrumbs to move; OS file/folder drops and Ctrl+V paste uploads; lightbox preview
 * navigation; and expiring/public sharing links.
 */

const VIEWS = ["grid", "list"] as const
const SORTS = storageSorts.map((s) => s.value)
const FILTERS = storageFilters.map((f) => f.value)
const DRAG_MIME = "application/x-deplogram-storage"

export const folderHref = (path: string) => `/dashboard/storage${path ? `/${path.split("/").map(encodeURIComponent).join("/")}` : ""}`
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")

export function StorageBrowser({ path }: { path: string }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [view, setView] = useLocalPreference("storage:view", "grid", VIEWS)
  const wide = useWideScreen()

  const q = params.get("q") ?? ""
  const sortParam = params.get("sort") as StorageSort | null
  const sort: StorageSort = sortParam && SORTS.includes(sortParam) ? sortParam : "name"
  const dirParam = params.get("dir") as SortDirection | null
  const dir: SortDirection = dirParam === "asc" || dirParam === "desc" ? dirParam : defaultDirectionForSort(sort)
  const filterParam = params.get("kind") as StorageFilter | null
  const filter: StorageFilter = filterParam && FILTERS.includes(filterParam) ? filterParam : "all"
  const selectedPath = params.get("file")

  const setParams = React.useCallback(
    (next: Record<string, string | null>) => {
      const search = new URLSearchParams(params.toString())
      for (const [key, value] of Object.entries(next)) {
        if (value) search.set(key, value)
        else search.delete(key)
      }
      const query = search.toString()
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
    },
    [params, pathname, router]
  )

  const list = useStorageList(path)
  const search = useStorageSearch(q)
  const searching = q.length > 0
  const source = searching ? search : list

  const allSorted = React.useMemo(() => sortItems(source.data?.items ?? [], sort, dir), [source.data, sort, dir])
  const items = React.useMemo(() => (filter === "all" ? allSorted : allSorted.filter((i) => matchesFilter(i, filter))), [allSorted, filter])
  const filesOnly = React.useMemo(() => items.filter((i) => i.kind === "file"), [items])

  const selected = selectedPath ? (items.find((i) => i.path === selectedPath) ?? null) : null
  const select = React.useCallback((item: StorageItem | null) => setParams({ file: item?.path ?? null }), [setParams])

  const { upload, uploadDroppedItems, pickFiles, pickFolder, setNewFolderOpen } = useStorage()
  const confirm = useConfirm()
  const deleteItems = useDeleteItems()
  const moveItems = useMoveItems()
  const createLink = useCreateLink()

  const [checked, setChecked] = React.useState<ReadonlySet<string>>(new Set())
  const lastToggledRef = React.useRef<string | null>(null)
  const [renaming, setRenaming] = React.useState<StorageItem | null>(null)
  const [moving, setMoving] = React.useState<StorageItem[] | null>(null)
  const [previewing, setPreviewing] = React.useState<StorageItem | null>(null)
  const [dropTarget, setDropTarget] = React.useState<string | null>(null)
  const [draggingExternal, setDraggingExternal] = React.useState(false)
  const dragDepth = React.useRef(0)

  // Clear checked selections on folder or search change.
  React.useEffect(() => {
    setChecked(new Set())
    lastToggledRef.current = null
  }, [path, q])

  const toggle = React.useCallback(
    (item: StorageItem, shiftKey = false) => {
      setChecked((prev) => {
        const next = new Set(prev)
        if (shiftKey && lastToggledRef.current) {
          const a = items.findIndex((i) => i.path === lastToggledRef.current)
          const b = items.findIndex((i) => i.path === item.path)
          if (a !== -1 && b !== -1) {
            const [start, end] = a < b ? [a, b] : [b, a]
            const shouldSelect = !prev.has(item.path)
            for (let idx = start; idx <= end; idx++) {
              if (shouldSelect) next.add(items[idx].path)
              else next.delete(items[idx].path)
            }
            return next
          }
        }
        if (next.has(item.path)) next.delete(item.path)
        else next.add(item.path)
        lastToggledRef.current = item.path
        return next
      })
    },
    [items]
  )

  const checkedItems = React.useMemo(() => items.filter((i) => checked.has(i.path)), [items, checked])

  const setSortColumn = (col: StorageSort) => {
    if (sort === col) {
      const nextDir = dir === "asc" ? "desc" : "asc"
      setParams({ dir: nextDir === defaultDirectionForSort(col) ? null : nextDir })
    } else {
      setParams({ sort: col === "name" ? null : col, dir: null })
    }
  }

  const requestDelete = React.useCallback(
    (targets: StorageItem[]) => {
      const folders = targets.filter((t) => t.kind === "folder")
      const bytes = targets.reduce((sum, t) => sum + t.size, 0)
      const one = targets.length === 1 ? targets[0] : null
      void confirm({
        title: one ? `Delete “${one.name}”?` : `Delete ${targets.length} items?`,
        description: [
          folders.length ? (one ? "The folder is deleted with everything inside it." : "Folders are deleted with everything inside them.") : null,
          `This frees ${formatBytes(bytes)} and can't be undone. Shared links stop working.`,
        ]
          .filter(Boolean)
          .join(" "),
        confirmLabel: one ? `Delete ${one.kind === "folder" ? "folder" : "file"}` : `Delete ${targets.length} items`,
        tone: "destructive",
        action: async () => {
          await deleteItems.mutateAsync(targets.map((t) => t.path))
          if (selected && targets.some((t) => t.path === selected.path)) select(null)
          if (previewing && targets.some((t) => t.path === previewing.path)) setPreviewing(null)
          setChecked(new Set())
          notify.success(one ? `“${one.name}” was deleted` : `${targets.length} items deleted`)
        },
      })
    },
    [confirm, deleteItems, previewing, select, selected]
  )

  const quickCopyLink = React.useCallback(
    async (item: StorageItem) => {
      if (item.kind !== "file") return
      if (item.publicUrl) {
        const url = resolveShareUrl(item.publicUrl)
        try {
          await navigator.clipboard.writeText(url)
          notify.success("Public URL copied", { description: "Permanent link copied to clipboard." })
        } catch {
          notify.error(new Error("Your browser blocked copying."), { title: "Couldn't copy" })
        }
        return
      }
      try {
        const created = await createLink.mutateAsync({ path: item.path, expiresIn: "1d" })
        const url = resolveShareUrl(created.url)
        await navigator.clipboard.writeText(url)
        notify.success("24h share link copied", { description: `Expires ${expiryFormat.format(new Date(created.expiresAt))}.` })
      } catch (caught) {
        notify.error(caught, { title: "Couldn't create link" })
      }
    },
    [createLink]
  )

  const quickDownload = React.useCallback(async (item: StorageItem) => {
    if (item.kind !== "file") return
    try {
      await downloadStorageFile(item)
    } catch (caught) {
      notify.error(caught, { title: "Couldn't download file" })
    }
  }, [])

  // ── Public folders ──────────────────────────────────────────────────────────
  const setPublic = useSetPublic()
  const togglePublic = React.useCallback(
    (folderPath: string, makePublic: boolean) => {
      const name = folderPath.split("/").pop() || "Storage"
      void confirm({
        title: makePublic ? `Make “${name}” public?` : `Make “${name}” private?`,
        description: makePublic
          ? "Anyone with a file's address can open every file in this folder and its subfolders — including files added later. Addresses never expire."
          : "Public addresses stop working right away. Share files with links that expire instead.",
        confirmLabel: makePublic ? "Make public" : "Make private",
        tone: makePublic ? "destructive" : "default",
        icon: makePublic ? "network" : "shield",
        action: async () => {
          await setPublic.mutateAsync({ path: folderPath, public: makePublic })
          notify.success(makePublic ? `“${name}” is public` : `“${name}” is private`)
        },
      })
    },
    [confirm, setPublic]
  )

  // ── Internal drag-and-drop move ─────────────────────────────────────────────
  const startInternalDrag = (event: React.DragEvent, item: StorageItem) => {
    const paths = checked.has(item.path) && checkedItems.length > 0 ? checkedItems.map((i) => i.path) : [item.path]
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify(paths))
    event.dataTransfer.effectAllowed = "move"
  }

  const canDropInternalInto = (event: React.DragEvent, folderPath: string) => {
    if (!event.dataTransfer.types.includes(DRAG_MIME)) return false
    return true
  }

  const handleInternalDrop = async (event: React.DragEvent, targetFolder: string) => {
    const raw = event.dataTransfer.getData(DRAG_MIME)
    setDropTarget(null)
    if (!raw) return
    event.preventDefault()
    event.stopPropagation()
    let paths: string[] = []
    try {
      paths = JSON.parse(raw) as string[]
    } catch {
      return
    }
    const valid = paths.filter((p) => {
      if (parentOf(p) === targetFolder) return false
      if (targetFolder === p || targetFolder.startsWith(`${p}/`)) return false
      return true
    })
    if (valid.length === 0) return
    try {
      const { moved } = await moveItems.mutateAsync({ paths: valid, to: targetFolder })
      if (moved > 0) {
        setChecked(new Set())
        if (selected && valid.includes(selected.path)) select(null)
        notify.success(
          valid.length === 1 ? `Moved to ${targetFolder ? `/${targetFolder}` : "Storage"}` : `Moved ${moved} items to ${targetFolder ? `/${targetFolder}` : "Storage"}`
        )
      }
    } catch (caught) {
      notify.error(caught, { title: "Couldn't move items" })
    }
  }

  // ── External OS file/folder drag-and-drop ───────────────────────────────────
  const hasOsFiles = (event: React.DragEvent) => event.dataTransfer.types.includes("Files") && !event.dataTransfer.types.includes(DRAG_MIME)
  const dropProps = searching
    ? {}
    : {
        onDragEnter: (event: React.DragEvent) => {
          if (!hasOsFiles(event)) return
          event.preventDefault()
          dragDepth.current++
          setDraggingExternal(true)
        },
        onDragOver: (event: React.DragEvent) => {
          if (hasOsFiles(event)) event.preventDefault()
        },
        onDragLeave: () => {
          if (dragDepth.current === 0) return
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setDraggingExternal(false)
        },
        onDrop: (event: React.DragEvent) => {
          if (!hasOsFiles(event)) return
          event.preventDefault()
          dragDepth.current = 0
          setDraggingExternal(false)
          if (event.dataTransfer.items?.length) {
            void uploadDroppedItems(event.dataTransfer.items, path)
          } else {
            upload([...event.dataTransfer.files], path)
          }
        },
      }

  // ── Paste files/screenshots directly into current folder ────────────────────
  React.useEffect(() => {
    if (searching) return
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest("input, textarea, select, [contenteditable=true], .monaco-editor")) return
      if (document.querySelector('[data-slot="dialog-content"], [data-slot="sheet-content"]')) return
      const files = [...(event.clipboardData?.files ?? [])]
      if (files.length === 0) return
      event.preventDefault()
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)
      const renamed = files.map((file, idx) =>
        file.name === "image.png" ? new File([file], `pasted-image-${stamp}${files.length > 1 ? `-${idx + 1}` : ""}.png`, { type: file.type }) : file
      )
      upload(renamed, path)
    }
    window.addEventListener("paste", onPaste)
    return () => window.removeEventListener("paste", onPaste)
  }, [path, searching, upload])

  // ── Keyboard shortcuts ──────────────────────────────────────────────────────
  const keys = React.useRef({ checkedItems, selected, items, requestDelete, setRenaming, setChecked, select, setPreviewing })
  keys.current = { checkedItems, selected, items, requestDelete, setRenaming, setChecked, select, setPreviewing }
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest("input, textarea, select, [contenteditable=true], [role=menu], .monaco-editor")) return
      if (document.querySelector('[data-slot="dialog-content"], [data-slot="sheet-content"]')) return
      const k = keys.current
      const targets = k.checkedItems.length ? k.checkedItems : k.selected ? [k.selected] : []
      if ((event.key === "Delete" || event.key === "Backspace") && targets.length) {
        event.preventDefault()
        k.requestDelete(targets)
      } else if (event.key === "F2" && targets.length === 1) {
        event.preventDefault()
        k.setRenaming(targets[0])
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a" && k.items.length) {
        event.preventDefault()
        k.setChecked(new Set(k.items.map((i) => i.path)))
      } else if (event.key === "Enter" && k.selected && k.selected.kind === "file" && !target?.closest("a, button")) {
        event.preventDefault()
        k.setPreviewing(k.selected)
      } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && k.items.length) {
        const selectable = k.items.filter((i) => i.kind === "file")
        if (selectable.length === 0) return
        event.preventDefault()
        const idx = k.selected ? selectable.findIndex((i) => i.path === k.selected?.path) : -1
        const nextIdx =
          event.key === "ArrowDown"
            ? idx < selectable.length - 1
              ? idx + 1
              : 0
            : idx > 0
              ? idx - 1
              : selectable.length - 1
        k.select(selectable[nextIdx])
      } else if (event.key === "Escape") {
        if (k.checkedItems.length) k.setChecked(new Set())
        else if (k.selected) k.select(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  // ── ⌘K commands ─────────────────────────────────────────────────────────────
  const here = path ? `/${path}` : "Storage"
  const commands = React.useMemo<CommandSource>(
    () => ({
      commands: [
        { id: "storage-upload-here", label: `Upload files to ${here}`, group: "This folder", kind: "action", icon: "upload", keywords: ["storage", "add", "file"], perform: pickFiles },
        { id: "storage-upload-folder-here", label: `Upload folder to ${here}`, group: "This folder", kind: "action", icon: "folder", keywords: ["storage", "directory", "folder"], perform: pickFolder },
        { id: "storage-new-folder-here", label: `New folder in ${here}`, group: "This folder", kind: "action", icon: "folder-plus", keywords: ["storage", "create"], perform: () => setNewFolderOpen(true) },
      ],
    }),
    [here, pickFiles, pickFolder, setNewFolderOpen]
  )
  useRegisterCommands("storage-here", commands)

  const itemMenu = (item: StorageItem) => (
    <ItemMenu
      item={item}
      onDetails={() => select(item)}
      onPreview={() => setPreviewing(item)}
      onCopyLink={() => void quickCopyLink(item)}
      onDownload={() => void quickDownload(item)}
      onRename={() => setRenaming(item)}
      onMove={() => setMoving([item])}
      onDelete={() => requestDelete([item])}
      onTogglePublic={() => togglePublic(item.path, !item.public)}
    />
  )

  const viewProps = {
    checked,
    onToggle: toggle,
    menu: itemMenu,
    anyChecked: checked.size > 0,
    onDragStartItem: startInternalDrag,
    dropTarget,
    setDropTarget,
    canDropInternalInto,
    onDropInternalInto: handleInternalDrop,
    onPreview: setPreviewing,
    onCopyLink: quickCopyLink,
    onDownload: quickDownload,
  }

  // Visible category pills based on items present in current view.
  const visibleFilters = React.useMemo(
    () =>
      storageFilters
        .map((f) => ({
          ...f,
          count: f.value === "all" ? allSorted.length : allSorted.filter((item) => matchesFilter(item, f.value)).length,
        }))
        .filter((f) => f.value === "all" || f.value === filter || f.count > 0),
    [allSorted, filter]
  )

  const changeFilter = (kind: string) => setParams({ kind: kind === "all" ? null : kind, file: null })
  const allChecked = items.length > 0 && checkedItems.length === items.length
  const isMobile = useIsMobile()

  return (
    <div className="relative grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_19rem] xl:grid-cols-[minmax(0,1fr)_20rem]" {...dropProps}>
      <div className="@container grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        {/* Top toolbar: breadcrumbs + search, sort & layout */}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <Breadcrumbs
            path={path}
            dropTarget={dropTarget}
            setDropTarget={setDropTarget}
            canDrop={canDropInternalInto}
            onDropInto={handleInternalDrop}
            isPublic={!searching && Boolean(list.data?.public)}
          />
          {allSorted.length > 0 && (
            <div className="@min-[690px]:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>
                  <span className="sr-only">Filter by type</span>
                  {filter === "all" ? "All types" : visibleFilters.find((f) => f.value === filter)?.label}
                  <Icon name="chevron-down" size="xs" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuRadioGroup value={filter} onValueChange={changeFilter}>
                    <DropdownMenuLabel>File type</DropdownMenuLabel>
                    {visibleFilters.map((f) => (
                      <DropdownMenuRadioItem key={f.value} value={f.value} closeOnClick>
                        {f.label} <span className="ml-auto text-xs text-muted-foreground">{f.count}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
          <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 @min-[690px]:w-auto">
            <SearchBox value={q} onChange={(value) => setParams({ q: value || null, file: null })} />
            <SortMenu value={sort} direction={dir} onChange={setSortColumn} />
            <Segmented
              label="Layout"
              value={view}
              onChange={setView}
              options={[
                { value: "grid", label: <LayoutLabel icon="grid" text="Grid" /> },
                { value: "list", label: <LayoutLabel icon="list" text="List" /> },
              ]}
            />
          </div>
        </div>

        {/* File type filters */}
        {allSorted.length > 0 && (
          <div className="hidden min-w-0 flex-wrap items-center gap-x-4 border-b border-border/75 @min-[690px]:flex" role="group" aria-label="Filter items by type">
            {visibleFilters.map((f) => {
              const active = filter === f.value
              return (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => changeFilter(f.value)}
                  className={cn(
                    "inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 text-[0.8125rem] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    active
                      ? "border-brand text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>{f.label}</span>
                  <span className={cn("rounded-md px-1.5 py-px text-[0.6875rem] tabular-nums", active ? "bg-brand/10 text-brand-ink" : "bg-muted text-muted-foreground")}>
                    {f.count}
                  </span>
                </button>
              )
            })}
          </div>
        )}

        <section aria-label={searching ? "Search results" : "Files"} className="min-w-0">
          {draggingExternal && (
            <div className="pointer-events-none fixed inset-4 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-brand/70 bg-background/80 backdrop-blur-sm">
              <div className="surface-raised grid justify-items-center gap-2 rounded-2xl px-6 py-5 text-center shadow-xl">
                <span className="grid size-11 place-items-center rounded-full bg-brand/15 text-brand-ink">
                  <Icon name="upload" size="md" />
                </span>
                <p className="text-sm font-medium">Drop files or folders to upload</p>
                <p className="font-mono text-xs text-muted-foreground">Destination: {here}</p>
              </div>
            </div>
          )}

          {!searching && list.data?.public && (
            <PublicNotice here={path} from={list.data.publicFrom} onMakePrivate={() => list.data?.publicFrom && togglePublic(list.data.publicFrom, false)} />
          )}

          {checkedItems.length > 0 && (
            <BulkBar
              count={checkedItems.length}
              totalBytes={checkedItems.reduce((sum, i) => sum + i.size, 0)}
              allChecked={allChecked}
              onAll={() => setChecked(new Set(items.map((i) => i.path)))}
              onClear={() => setChecked(new Set())}
              onMove={() => setMoving(checkedItems)}
              onDelete={() => requestDelete(checkedItems)}
            />
          )}

          {searching && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <p>
                {search.data ? `${items.length} ${items.length === 1 ? "result" : "results"}` : "Searching"} for “{q}” across Storage
              </p>
              <button type="button" onClick={() => setParams({ q: null })} className="underline-offset-2 hover:text-foreground hover:underline">
                Clear search
              </button>
            </div>
          )}

          {source.isPending ? (
            <BrowserSkeleton view={view} />
          ) : source.isError ? (
            source.error instanceof ApiError && source.error.status === 404 ? (
              <EmptyState
                icon="folder"
                title="That folder doesn't exist."
                description="It may have been moved or deleted."
                actions={
                  <Link href={folderHref("")} className={buttonVariants({ variant: "outline" })}>
                    Back to Storage
                  </Link>
                }
              />
            ) : (
              <ErrorState title="This folder didn't load." onRetry={() => source.refetch()} retrying={source.isRefetching} />
            )
          ) : items.length === 0 ? (
            searching || filter !== "all" ? (
              <EmptyState
                variant="plain"
                size="compact"
                icon="search"
                title={searching ? `Nothing matches “${q}”.` : `No ${storageFilters.find((f) => f.value === filter)?.label.toLowerCase()} in this folder.`}
                description={searching ? "Try another name, or clear the search." : "Switch back to All items or upload new files."}
                actions={
                  <Button variant="outline" size="sm" onClick={() => setParams({ q: null, kind: null })}>
                    Reset filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon="folder"
                title={path ? "This folder is empty." : "Nothing stored yet."}
                description="Upload files, drop a folder here, or paste an image from your clipboard."
                actions={
                  <>
                    <Button onClick={pickFiles}>
                      <Icon name="upload" /> Upload files
                    </Button>
                    <Button variant="outline" onClick={() => setNewFolderOpen(true)}>
                      <Icon name="folder-plus" /> New folder
                    </Button>
                  </>
                }
              />
            )
          ) : view === "grid" ? (
            <GridView items={items} selected={selected} onSelect={select} showFolder={searching} {...viewProps} />
          ) : (
            <ListView
              items={items}
              selected={selected}
              onSelect={select}
              showFolder={searching}
              sort={sort}
              dir={dir}
              onSort={setSortColumn}
              allChecked={allChecked}
              onToggleAll={() => setChecked(allChecked ? new Set() : new Set(items.map((i) => i.path)))}
              {...viewProps}
            />
          )}
        </section>
      </div>

      {/* Details inspector: sticky beside files on wide screens, sheet below lg */}
      <aside aria-label="Details inspector" className="sticky top-20 hidden min-w-0 grid-cols-[minmax(0,1fr)] gap-4 lg:grid">
        {selected && wide ? (
          <FileDetails
            key={selected.path}
            item={selected}
            onClose={() => select(null)}
            onRename={() => setRenaming(selected)}
            onMove={() => setMoving([selected])}
            onDelete={() => requestDelete([selected])}
            onPreview={() => setPreviewing(selected)}
          />
        ) : (
          <FolderInspector
            path={path}
            items={allSorted}
            isPublic={!searching && Boolean(list.data?.public)}
            searching={searching}
            onTogglePublic={() => togglePublic(path, true)}
            onUpload={pickFiles}
            onUploadFolder={pickFolder}
          />
        )}
        {!selected && <StorageUsageBar />}
      </aside>

      <Sheet open={selected != null && !wide} onOpenChange={(open) => !open && select(null)}>
        <SheetContent
          side={isMobile ? "bottom" : "right"}
          className={cn("overflow-y-auto p-0", isMobile ? "max-h-[88svh] rounded-t-2xl" : "w-full max-w-sm")}
          showCloseButton={false}
        >
          <SheetTitle className="sr-only">{selected?.name ?? "File"}</SheetTitle>
          {selected && !wide && (
            <FileDetails
              key={selected.path}
              item={selected}
              onClose={() => select(null)}
              onRename={() => setRenaming(selected)}
              onMove={() => setMoving([selected])}
              onDelete={() => requestDelete([selected])}
              onPreview={() => setPreviewing(selected)}
            />
          )}
        </SheetContent>
      </Sheet>

      <NewFolderDialog />
      <PreviewDialog
        item={previewing}
        files={filesOnly}
        onNavigate={(next) => {
          setPreviewing(next)
          select(next)
        }}
        onCopyLink={(file) => void quickCopyLink(file)}
        onClose={() => setPreviewing(null)}
      />
      <RenameDialog
        item={renaming}
        onClose={(renamed) => {
          if (renamed && selected && selected.path === renaming?.path) select(renamed)
          if (renamed && previewing && previewing.path === renaming?.path) setPreviewing(renamed)
          setRenaming(null)
        }}
      />
      <MoveDialog
        items={moving}
        onClose={(moved) => {
          if (moved) {
            setChecked(new Set())
            if (selected && moving?.some((m) => m.path === selected.path)) select(null)
          }
          setMoving(null)
        }}
      />
    </div>
  )
}

function useWideScreen() {
  const [wide, setWide] = React.useState(false)
  React.useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)")
    const update = () => setWide(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  return wide
}

// ── Toolbar pieces ─────────────────────────────────────────────────────────────────

function Breadcrumbs({
  path,
  dropTarget,
  setDropTarget,
  canDrop,
  onDropInto,
  isPublic,
}: {
  path: string
  dropTarget: string | null
  setDropTarget: (target: string | null) => void
  canDrop: (e: React.DragEvent, target: string) => boolean
  onDropInto: (e: React.DragEvent, target: string) => void
  isPublic: boolean
}) {
  const parts = path ? path.split("/") : []

  const dropZoneProps = (targetPath: string, isCurrent: boolean) =>
    isCurrent
      ? {}
      : {
          onDragOver: (e: React.DragEvent) => {
            if (!canDrop(e, targetPath)) return
            e.preventDefault()
            setDropTarget(targetPath)
          },
          onDragLeave: () => setDropTarget(null),
          onDrop: (e: React.DragEvent) => void onDropInto(e, targetPath),
        }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <nav aria-label="Folder" className="min-w-0">
        <ol className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
          <li>
            {parts.length ? (
              <Link
                href={folderHref("")}
                {...dropZoneProps("", false)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                  dropTarget === "" && "bg-brand/15 text-brand-ink ring-2 ring-brand/60"
                )}
              >
                <Icon name="database" size="xs" /> Storage
              </Link>
            ) : (
              <span aria-current="page" className="flex items-center gap-2 py-1 text-lg font-semibold tracking-tight text-foreground">
                <Icon name="folder" size="sm" className="text-brand-ink" /> My files
              </span>
            )}
          </li>
          {parts.map((part, i) => {
            const last = i === parts.length - 1
            const segPath = parts.slice(0, i + 1).join("/")
            const href = folderHref(segPath)
            return (
              <li key={href} className="flex min-w-0 items-center gap-1">
                <Icon name="chevron-right" size="xs" className="text-muted-foreground/60" />
                {last ? (
                  <span aria-current="page" className="flex items-center gap-1.5 truncate px-2 py-1 font-medium text-foreground">
                    <span className="truncate">{part}</span>
                    {isPublic && <PublicChip />}
                  </span>
                ) : (
                  <Link
                    href={href}
                    {...dropZoneProps(segPath, false)}
                    className={cn(
                      "truncate rounded-full px-2.5 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                      dropTarget === segPath && "bg-brand/15 text-brand-ink ring-2 ring-brand/60"
                    )}
                  >
                    {part}
                  </Link>
                )}
              </li>
            )
          })}
        </ol>
      </nav>
      {path && (
        <button
          type="button"
          title="Copy folder path"
          aria-label="Copy folder path"
          onClick={() => {
            void navigator.clipboard
              .writeText(path)
              .then(() => notify.success("Path copied", { description: path }))
              .catch(() => {})
          }}
          className="hidden size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:inline-flex"
        >
          <Icon name="copy" size="xs" />
        </button>
      )}
    </div>
  )
}

function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [draft, setDraft] = React.useState(value)
  React.useEffect(() => setDraft(value), [value])
  React.useEffect(() => {
    if (draft === value) return
    const id = window.setTimeout(() => onChange(draft.trim()), 250)
    return () => window.clearTimeout(id)
  }, [draft, value, onChange])
  return (
    <label className="surface-sunken relative flex h-9 w-full items-center gap-2 rounded-full border border-input px-3.5 focus-within:ring-2 focus-within:ring-ring/50 @min-[350px]:w-auto @min-[350px]:min-w-32 @min-[350px]:flex-1 @min-[690px]:w-48">
      <Icon name="search" size="xs" className="shrink-0 text-muted-foreground" />
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setDraft("")}
        placeholder="Search…"
        aria-label="Search all files"
        className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
      />
      {draft && (
        <button type="button" aria-label="Clear search" onClick={() => setDraft("")} className="text-muted-foreground hover:text-foreground">
          <Icon name="x" size="xs" />
        </button>
      )}
    </label>
  )
}

function SortMenu({
  value,
  direction,
  onChange,
}: {
  value: StorageSort
  direction: SortDirection
  onChange: (value: StorageSort) => void
}) {
  const current = storageSorts.find((s) => s.value === value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        <Icon name={direction === "asc" ? "sort-asc" : "sort-desc"} />
        <span className="sr-only">Sort by</span> {current?.label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuRadioGroup value={value}>
          <DropdownMenuLabel>Sort by (click again to flip)</DropdownMenuLabel>
          {storageSorts.map((s) => (
            <DropdownMenuRadioItem key={s.value} value={s.value} closeOnClick onClick={() => onChange(s.value)}>
              <span className="flex flex-1 items-center justify-between gap-2">
                {s.label}
                {s.value === value && (
                  <span className="font-mono text-[0.625rem] text-muted-foreground uppercase">{direction}</span>
                )}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function LayoutLabel({ icon, text }: { icon: "grid" | "list"; text: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <Icon name={icon} size="xs" />
      <span className="sr-only @min-[740px]:not-sr-only">{text}</span>
    </span>
  )
}

// ── Items: Grid & List ─────────────────────────────────────────────────────────────

type ItemsProps = {
  items: StorageItem[]
  selected: StorageItem | null
  onSelect: (item: StorageItem) => void
  showFolder: boolean
  checked: ReadonlySet<string>
  onToggle: (item: StorageItem, shiftKey?: boolean) => void
  menu: (item: StorageItem) => React.ReactNode
  anyChecked: boolean
  onDragStartItem: (e: React.DragEvent, item: StorageItem) => void
  dropTarget: string | null
  setDropTarget: (path: string | null) => void
  canDropInternalInto: (e: React.DragEvent, target: string) => boolean
  onDropInternalInto: (e: React.DragEvent, target: string) => Promise<void>
  onPreview: (item: StorageItem) => void
  onCopyLink: (item: StorageItem) => Promise<void>
  onDownload: (item: StorageItem) => Promise<void>
}

const folderSummary = (item: StorageItem) => `${item.items ?? 0} ${item.items === 1 ? "item" : "items"} · ${formatBytes(item.size)}`

function FolderIn({ item }: { item: StorageItem }) {
  const parent = parentOf(item.path)
  return <span className="truncate text-xs text-muted-foreground">in {parent ? `/${parent}` : "Storage"}</span>
}

function GridView({
  items,
  selected,
  onSelect,
  showFolder,
  checked,
  onToggle,
  menu,
  anyChecked,
  onDragStartItem,
  dropTarget,
  setDropTarget,
  canDropInternalInto,
  onDropInternalInto,
  onPreview,
  onCopyLink,
}: ItemsProps) {
  const folders = items.filter((i) => i.kind === "folder")
  const files = items.filter((i) => i.kind === "file")
  return (
    <div className="grid gap-6">
      {folders.length > 0 && (
        <div className="grid gap-2.5">
          <p className="text-sm font-medium">Folders <span className="ml-1 text-xs text-muted-foreground">{folders.length}</span></p>
          <ul aria-label="Folders" className="grid gap-3 @min-[420px]:grid-cols-2 @min-[700px]:grid-cols-3">
            {folders.map((folder) => {
              const isDrop = dropTarget === folder.path
              return (
                <li
                  key={folder.path}
                  draggable
                  onDragStart={(e) => onDragStartItem(e, folder)}
                  onDragOver={(e) => {
                    if (!canDropInternalInto(e, folder.path)) return
                    e.preventDefault()
                    setDropTarget(folder.path)
                  }}
                  onDragLeave={() => setDropTarget(null)}
                  onDrop={(e) => void onDropInternalInto(e, folder.path)}
                >
                  <div
                    className={cn(
                      "group/folder relative flex items-center gap-3 rounded-xl border border-border/75 bg-card px-3.5 py-4 shadow-sm transition-colors hover:border-foreground/25",
                      checked.has(folder.path) && "border-brand/60 ring-2 ring-brand/30",
                      isDrop && "border-brand bg-brand/8 ring-2 ring-brand/60"
                    )}
                  >
                    <span className="relative flex size-9 shrink-0 items-center justify-center">
                      <span className={cn("transition-opacity", anyChecked ? "opacity-0" : "group-hover/folder:opacity-0 group-focus-within/folder:opacity-0")}><FolderMark /></span>
                      <span className="absolute inset-0 grid place-items-center">
                        <ItemCheckbox item={folder} checked={checked.has(folder.path)} onToggle={onToggle} visible={anyChecked} />
                      </span>
                    </span>
                    <Link
                      href={folderHref(folder.path)}
                      className="grid min-w-0 flex-1 outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring/60 focus-visible:after:ring-inset"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-sm font-medium">{folder.name}</span>
                        {folder.public && <PublicChip />}
                      </span>
                      {showFolder ? <FolderIn item={folder} /> : <span className="truncate text-xs text-muted-foreground tabular-nums">
                        {folder.items ?? 0} {folder.items === 1 ? "item" : "items"}
                        <span className="@min-[420px]:@max-[480px]:hidden"> · {formatBytes(folder.size)}</span>
                      </span>}
                    </Link>
                    <span className="relative z-10 -mr-1.5">{menu(folder)}</span>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {files.length > 0 && (
        <div className="grid gap-2.5">
          <p className="text-sm font-medium">Files <span className="ml-1 text-xs text-muted-foreground">{files.length}</span></p>
          <ul aria-label="Files" className="grid grid-cols-2 gap-3 @min-[530px]:grid-cols-3 @min-[760px]:grid-cols-4 @min-[1050px]:grid-cols-5">
            {files.map((file) => {
              const kind = kindOf(file)
              const active = selected?.path === file.path
              const ticked = checked.has(file.path)
              const canPreview = previewKindOf(file) !== "none"
              return (
                <li
                  key={file.path}
                  draggable
                  onDragStart={(e) => onDragStartItem(e, file)}
                  className="group/tile relative min-w-0"
                >
                  <span
                    className={cn(
                      "absolute top-1.5 left-1.5 z-10 flex rounded-lg bg-card/90 p-1 backdrop-blur-sm transition-opacity",
                      !anyChecked && !ticked && "pointer-events-none opacity-0 group-hover/tile:pointer-events-auto group-hover/tile:opacity-100 focus-within:opacity-100 [@media(pointer:coarse)]:pointer-events-auto [@media(pointer:coarse)]:opacity-100"
                    )}
                  >
                    <ItemCheckbox item={file} checked={ticked} onToggle={onToggle} visible />
                  </span>

                  {/* Hover quick actions */}
                  <span className="pointer-events-none absolute top-1.5 right-1.5 z-10 flex items-center gap-0.5 rounded-full border border-border/70 bg-card/95 p-0.5 opacity-0 backdrop-blur-md transition-opacity group-hover/tile:pointer-events-auto group-hover/tile:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 has-aria-expanded:opacity-100 [@media(pointer:coarse)]:pointer-events-auto [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:[&>button:not(:last-child)]:hidden">
                    {canPreview && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Preview ${file.name}`}
                        title="Preview"
                        onClick={() => onPreview(file)}
                      >
                        <Icon name="scan-search" size="xs" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Copy share link for ${file.name}`}
                      title={file.publicUrl ? "Copy public link" : "Copy 24h share link"}
                      onClick={() => void onCopyLink(file)}
                    >
                      <Icon name="link" size="xs" />
                    </Button>
                    {menu(file)}
                  </span>

                  <button
                    type="button"
                    onClick={() => onSelect(file)}
                    onDoubleClick={() => {
                      onSelect(file)
                      onPreview(file)
                    }}
                    aria-pressed={active}
                    className={cn(
                      "group/file relative grid w-full min-w-0 grid-cols-[minmax(0,1fr)] overflow-hidden rounded-xl border bg-card text-left shadow-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                      active || ticked
                        ? "border-brand/70 ring-2 ring-brand/40"
                        : "border-border/70 hover:border-foreground/25"
                    )}
                  >
                    <span className="workspace-grid surface-band relative grid aspect-[16/10] min-h-28 w-full place-items-center overflow-hidden border-b border-border/70">
                      <Thumbnail
                        src={file.thumbnailUrl}
                        className="absolute inset-0 size-full object-cover transition-transform duration-500 ease-out-expo motion-safe:group-hover/file:scale-[1.03]"
                        fallback={
                          <span className="surface-raised relative flex h-16 w-13 flex-col items-center justify-center gap-1 rounded-md border border-foreground/10 shadow-md transition-transform motion-safe:group-hover/file:-translate-y-1">
                            <span aria-hidden className="absolute top-0 right-0 size-3 rounded-bl-sm bg-foreground/10 [clip-path:polygon(0_0,100%_100%,0_100%)]" />
                            <Icon name={kindMeta[kind].icon} size="sm" className="text-brand-ink" />
                            <span className="max-w-full truncate px-1 text-[0.625rem] font-semibold tracking-wide text-muted-foreground">
                              {typeLabel(file)}
                            </span>
                          </span>
                        }
                      />
                      {file.public && (
                        <span className="absolute right-2 bottom-2">
                          <PublicChip />
                        </span>
                      )}
                    </span>
                    <span className="grid min-w-0 gap-1 px-3 py-3">
                      <span className="truncate text-sm font-medium">{file.name}</span>
                      {showFolder ? (
                        <FolderIn item={file} />
                      ) : (
                        <span className="flex items-center justify-between gap-2 font-mono text-[0.6875rem] text-muted-foreground tabular-nums">
                          <span className="truncate">{formatBytes(file.size)}</span>
                          <span className="shrink-0 font-sans">{formatRelativeTime(file.updatedAt)}</span>
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

function ListView({
  items,
  selected,
  onSelect,
  showFolder,
  checked,
  onToggle,
  menu,
  anyChecked,
  sort,
  dir,
  onSort,
  allChecked,
  onToggleAll,
  onDragStartItem,
  dropTarget,
  setDropTarget,
  canDropInternalInto,
  onDropInternalInto,
  onPreview,
  onCopyLink,
  onDownload,
}: ItemsProps & {
  sort: StorageSort
  dir: SortDirection
  onSort: (col: StorageSort) => void
  allChecked: boolean
  onToggleAll: () => void
}) {
  const sortIcon = (col: StorageSort) => (sort === col ? <Icon name={dir === "asc" ? "sort-asc" : "sort-desc"} size="xs" /> : null)

  return (
    <div className="overflow-hidden rounded-2xl border border-border/70 bg-card">
      <div className="workspace-grid surface-band hidden items-center gap-3 border-b border-border/60 py-2.5 pr-4 pl-4 text-xs font-medium text-muted-foreground @min-[640px]:grid @min-[640px]:grid-cols-[auto_minmax(0,1fr)_5.5rem_4.5rem_6.5rem_6.5rem]">
        <Checkbox checked={allChecked} onCheckedChange={onToggleAll} aria-label="Select all items" />
        <button type="button" onClick={() => onSort("name")} className="flex items-center gap-1 text-left transition-colors hover:text-foreground">
          Name {sortIcon("name")}
        </button>
        <button type="button" onClick={() => onSort("-size")} className="flex items-center justify-end gap-1 text-right transition-colors hover:text-foreground">
          {sortIcon("-size")} Size
        </button>
        <button type="button" onClick={() => onSort("type")} className="flex items-center gap-1 text-left transition-colors hover:text-foreground">
          Type {sortIcon("type")}
        </button>
        <button type="button" onClick={() => onSort("-updated")} className="flex items-center gap-1 text-left transition-colors hover:text-foreground">
          Modified {sortIcon("-updated")}
        </button>
        <span className="text-right">Actions</span>
      </div>
      <ul className="divide-y divide-border/60">
        {items.map((item) => {
          const kind = kindOf(item)
          const active = selected?.path === item.path
          const isDrop = item.kind === "folder" && dropTarget === item.path
          const canPreview = item.kind === "file" && previewKindOf(item) !== "none"

          const content = (
            <>
              <span className="flex min-w-0 items-center gap-3">
                <span className="surface-raised flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg text-muted-foreground">
                  <Thumbnail src={item.thumbnailUrl} className="size-full object-cover" fallback={item.kind === "folder" ? <span className="scale-65"><FolderMark /></span> : <Icon name={kindMeta[kind].icon} size="xs" />} />
                </span>
                <span className="grid min-w-0">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{item.name}</span>
                    {item.public && <PublicChip />}
                  </span>
                  {showFolder ? (
                    <FolderIn item={item} />
                  ) : (
                    <span className="truncate text-xs text-muted-foreground @min-[640px]:hidden">
                      {item.kind === "folder" ? folderSummary(item) : `${formatBytes(item.size)} · ${formatRelativeTime(item.updatedAt)}`}
                    </span>
                  )}
                </span>
              </span>
              <span className="hidden text-right font-mono text-xs text-muted-foreground tabular-nums @min-[640px]:block">{formatBytes(item.size)}</span>
              <span className="hidden text-xs text-muted-foreground @min-[640px]:block">{typeLabel(item)}</span>
              <span className="hidden text-xs text-muted-foreground tabular-nums @min-[640px]:block" title={new Date(item.updatedAt).toLocaleString()}>
                {formatRelativeTime(item.updatedAt)}
              </span>
            </>
          )

          const rowClass = cn(
            "grid w-full grid-cols-[minmax(0,1fr)] items-center gap-3 px-2 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset @min-[640px]:grid-cols-[minmax(0,1fr)_5.5rem_4.5rem_6.5rem]"
          )

          return (
            <li
              key={item.path}
              draggable
              onDragStart={(e) => onDragStartItem(e, item)}
              {...(item.kind === "folder"
                ? {
                    onDragOver: (e: React.DragEvent) => {
                      if (!canDropInternalInto(e, item.path)) return
                      e.preventDefault()
                      setDropTarget(item.path)
                    },
                    onDragLeave: () => setDropTarget(null),
                    onDrop: (e: React.DragEvent) => void onDropInternalInto(e, item.path),
                  }
                : {})}
              className={cn(
                "group/row relative flex items-center pr-3 pl-4 transition-colors",
                active ? "bg-brand/10" : checked.has(item.path) ? "bg-brand/5" : "hover:bg-muted/40",
                isDrop && "bg-brand/15 ring-2 ring-brand/60 ring-inset"
              )}
            >
              {active && <span aria-hidden className="metal-brand absolute inset-y-1.5 left-0 w-[3px] rounded-full" />}
              <span className="flex shrink-0 pr-1.5">
                <ItemCheckbox item={item} checked={checked.has(item.path)} onToggle={onToggle} visible={anyChecked} />
              </span>
              <div className="min-w-0 flex-1">
                {item.kind === "folder" ? (
                  <Link href={folderHref(item.path)} className={rowClass}>
                    {content}
                  </Link>
                ) : (
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelect(item)}
                    onDoubleClick={() => {
                      onSelect(item)
                      onPreview(item)
                    }}
                    className={rowClass}
                  >
                    {content}
                  </button>
                )}
              </div>
              <span className="flex shrink-0 items-center justify-end gap-0.5 @min-[640px]:w-[6.5rem]">
                {canPreview && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Preview ${item.name}`}
                    onClick={() => onPreview(item)}
                    className="hidden opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 @min-[640px]:inline-flex"
                  >
                    <Icon name="scan-search" size="xs" />
                  </Button>
                )}
                {item.kind === "file" && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Copy share link for ${item.name}`}
                      onClick={() => void onCopyLink(item)}
                      className="hidden opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 @min-[640px]:inline-flex"
                    >
                      <Icon name="link" size="xs" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Download ${item.name}`}
                      onClick={() => void onDownload(item)}
                      className="hidden opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 @min-[640px]:inline-flex"
                    >
                      <Icon name="download" size="xs" />
                    </Button>
                  </>
                )}
                {menu(item)}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Thumbnail({ src, className, fallback }: { src: string | null; className?: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [src])
  if (!src || failed) return <>{fallback}</>
  // eslint-disable-next-line @next/next/no-img-element -- generated or signed thumbnails
  return <img src={src} alt="" onError={() => setFailed(true)} className={className} />
}

function ItemCheckbox({
  item,
  checked,
  onToggle,
  visible,
}: {
  item: StorageItem
  checked: boolean
  onToggle: (item: StorageItem, shiftKey?: boolean) => void
  visible: boolean
}) {
  const shiftRef = React.useRef(false)
  return (
    <Checkbox
      checked={checked}
      onClick={(e) => {
        shiftRef.current = e.shiftKey
      }}
      onCheckedChange={() => {
        onToggle(item, shiftRef.current)
        shiftRef.current = false
      }}
      aria-label={`Select ${item.name}`}
      className={cn(
        "relative z-10",
        !visible && !checked && "opacity-0 group-hover/row:opacity-100 group-hover/folder:opacity-100 group-focus-within/folder:opacity-100 focus-visible:opacity-100"
      )}
    />
  )
}

function ItemMenu({
  item,
  onDetails,
  onPreview,
  onCopyLink,
  onDownload,
  onRename,
  onMove,
  onDelete,
  onTogglePublic,
}: {
  item: StorageItem
  onDetails: () => void
  onPreview: () => void
  onCopyLink: () => void
  onDownload: () => void
  onRename: () => void
  onMove: () => void
  onDelete: () => void
  onTogglePublic: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={`Actions for ${item.name}`} />}>
        <Icon name="more" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {item.kind === "folder" ? (
          <DropdownMenuItem render={<Link href={folderHref(item.path)} />}>
            <Icon name="folder" /> Open folder
          </DropdownMenuItem>
        ) : (
          <>
            {previewKindOf(item) !== "none" && (
              <DropdownMenuItem onClick={onPreview}>
                <Icon name="scan-search" /> Preview
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={onDetails}>
              <Icon name="file" /> Details &amp; sharing
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onCopyLink}>
              <Icon name="link" /> {item.publicUrl ? "Copy public URL" : "Copy 24h link"}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onDownload}>
              <Icon name="download" /> Download
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onRename}>
          <Icon name="feather" /> Rename
          <DropdownMenuShortcut>F2</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onMove}>
          <Icon name="folder" /> Move to…
        </DropdownMenuItem>
        {item.kind === "folder" && (
          <DropdownMenuItem onClick={onTogglePublic}>
            <Icon name={item.public ? "shield" : "network"} /> {item.public ? "Make private…" : "Make public…"}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          <Icon name="trash" /> Delete
          <DropdownMenuShortcut>Del</DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function BulkBar({
  count,
  totalBytes,
  allChecked,
  onAll,
  onClear,
  onMove,
  onDelete,
}: {
  count: number
  totalBytes: number
  allChecked: boolean
  onAll: () => void
  onClear: () => void
  onMove: () => void
  onDelete: () => void
}) {
  return (
    <div className="sticky top-16 z-20 mb-3 flex animate-in flex-wrap items-center gap-2.5 rounded-2xl border border-brand/40 bg-card px-4 py-2.5 shadow-lg duration-200 fade-in slide-in-from-top-1">
      <span className="text-sm font-medium tabular-nums">
        {count} selected <span className="font-mono text-xs font-normal text-muted-foreground">({formatBytes(totalBytes)})</span>
      </span>
      {!allChecked && (
        <Button variant="ghost" size="xs" onClick={onAll}>
          Select all
        </Button>
      )}
      <span className="ml-auto flex items-center gap-1.5">
        <Button variant="outline" size="sm" onClick={onMove}>
          <Icon name="folder" /> Move to…
        </Button>
        <Button variant="destructive" size="sm" onClick={onDelete}>
          <Icon name="trash" /> Delete
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Clear selection" onClick={onClear}>
          <Icon name="x" />
        </Button>
      </span>
    </div>
  )
}

// ── Inspector & Preview ────────────────────────────────────────────────────────────

const expiryFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

function PublicNotice({ here, from, onMakePrivate }: { here: string; from: string | null; onMakePrivate: () => void }) {
  const self = from === here
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-success/25 bg-success/[0.06] px-4 py-2.5 text-sm">
      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-success/15 text-success">
        <Icon name="network" size="sm" />
      </span>
      <p className="min-w-0 flex-1">
        <span className="font-medium">{self ? "This folder is public." : `Public because /${from} is public.`}</span>{" "}
        <span className="text-muted-foreground">Anyone with a file’s URL can open it.</span>
      </p>
      {from && (
        <Button variant="outline" size="sm" onClick={onMakePrivate}>
          <Icon name="shield" /> Make {self ? "it" : `/${from}`} private
        </Button>
      )}
    </div>
  )
}

/** Current folder summary and upload target. */
function FolderInspector({
  path,
  items,
  isPublic,
  searching,
  onTogglePublic,
  onUpload,
  onUploadFolder,
}: {
  path: string
  items: StorageItem[]
  isPublic: boolean
  searching: boolean
  onTogglePublic: () => void
  onUpload: () => void
  onUploadFolder: () => void
}) {
  const folders = items.filter((i) => i.kind === "folder").length
  const files = items.filter((i) => i.kind === "file").length
  const totalBytes = items.reduce((sum, i) => sum + i.size, 0)
  const folderName = path ? path.split("/").pop()! : "Storage overview"

  return (
    <section aria-label="Folder details" className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm">
      <div className="surface-band flex items-center justify-between gap-2 border-b border-border/65 px-4 py-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <Icon name={searching ? "search" : "folder"} size="xs" />
          <span className="truncate">{searching ? "Search results" : folderName}</span>
        </h2>
        {path && !searching && (
          <span className={cn("inline-flex items-center gap-1 text-xs", isPublic ? "text-success" : "text-muted-foreground")}>
            <Icon name={isPublic ? "network" : "lock"} size="xs" />
            {isPublic ? "Public" : "Private"}
          </span>
        )}
      </div>
      <dl className="grid grid-cols-3 divide-x divide-border/70 py-4 text-center">
        {[
          ["Folders", folders],
          ["Files", files],
          ["Total size", formatBytes(totalBytes)],
        ].map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse gap-1">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-base font-semibold tracking-tight tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {!searching && (
        <div className="grid gap-2 px-4 pb-4">
          <div className="workspace-grid surface-sunken grid justify-items-center gap-1 rounded-xl border border-dashed border-foreground/15 px-3 py-4 text-center transition-colors hover:border-brand/60">
            <button type="button" onClick={onUpload} className="group flex w-full flex-col items-center gap-2 rounded-lg text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
              <StorageStack className="h-20" />
              <span>Drop files here or <span className="text-brand-ink group-hover:underline">browse</span></span>
            </button>
            <button type="button" onClick={onUploadFolder} className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
              Upload a folder
            </button>
          </div>
          {path && !isPublic && (
            <Button variant="outline" size="sm" onClick={onTogglePublic}>
              <Icon name="network" /> Make folder public
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

/** Lightbox preview modal with Previous/Next stepping, download, and sharing actions. */
function PreviewDialog({
  item,
  files,
  onNavigate,
  onCopyLink,
  onClose,
}: {
  item: StorageItem | null
  files: StorageItem[]
  onNavigate: (item: StorageItem) => void
  onCopyLink: (item: StorageItem) => void
  onClose: () => void
}) {
  const [downloading, setDownloading] = React.useState(false)
  const index = item ? files.findIndex((f) => f.path === item.path) : -1
  const prev = index > 0 ? files[index - 1] : null
  const next = index >= 0 && index < files.length - 1 ? files[index + 1] : null

  React.useEffect(() => {
    if (!item) return
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest("input, textarea, .monaco-editor")) return
      if (e.key === "ArrowLeft" && prev) {
        e.preventDefault()
        onNavigate(prev)
      } else if (e.key === "ArrowRight" && next) {
        e.preventDefault()
        onNavigate(next)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [item, prev, next, onNavigate])

  const handleDownload = async () => {
    if (!item) return
    setDownloading(true)
    try {
      await downloadStorageFile(item)
    } catch (caught) {
      notify.error(caught, { title: "Couldn't download file" })
    } finally {
      setDownloading(false)
    }
  }

  return (
    <Dialog open={item != null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] gap-4 overflow-y-auto sm:max-w-[740px] md:max-w-[940px]">
        {item && (
          <>
            <DialogHeader className="flex-row flex-wrap items-start justify-between gap-3 pr-8">
              <div className="grid min-w-0 gap-1">
                <DialogTitle className="flex items-center gap-2">
                  <Icon name={kindMeta[kindOf(item)].icon} size="sm" className="shrink-0 text-muted-foreground" />
                  <span className="truncate">{item.name}</span>
                </DialogTitle>
                <DialogDescription className="font-mono text-xs">
                  {formatBytes(item.size)} · {item.contentType ?? typeLabel(item)} · {parentOf(item.path) ? `/${parentOf(item.path)}` : "Storage"}
                </DialogDescription>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {files.length > 1 && index >= 0 && (
                  <div className="mr-1 flex items-center gap-1">
                    <Button variant="outline" size="icon-sm" disabled={!prev} aria-label="Previous file" onClick={() => prev && onNavigate(prev)}>
                      <Icon name="arrow-left" size="xs" />
                    </Button>
                    <span className="px-1 font-mono text-xs text-muted-foreground tabular-nums">
                      {index + 1} / {files.length}
                    </span>
                    <Button variant="outline" size="icon-sm" disabled={!next} aria-label="Next file" onClick={() => next && onNavigate(next)}>
                      <Icon name="arrow-right" size="xs" />
                    </Button>
                  </div>
                )}
                <Button variant="outline" size="sm" onClick={() => onCopyLink(item)}>
                  <Icon name="link" /> {item.publicUrl ? "Copy URL" : "Share 24h"}
                </Button>
                <Button variant="outline" size="sm" loading={downloading} onClick={() => void handleDownload()}>
                  {!downloading && <Icon name="download" />} Download
                </Button>
              </div>
            </DialogHeader>
            <FilePreview item={item} size="large" />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function PublicChip() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/12 px-2 py-0.5 text-[0.625rem] font-medium text-success">
      <Icon name="network" className="size-2.5!" /> Public
    </span>
  )
}

function PublicAddress({ url }: { url: string }) {
  const fullUrl = resolveShareUrl(url)
  const copy = () => {
    void navigator.clipboard
      .writeText(fullUrl)
      .then(() => notify.success("Address copied", { description: "Permanent URL works for anyone until the folder is made private." }))
      .catch(() => notify.error(new Error("Your browser blocked copying."), { title: "Couldn't copy" }))
  }
  return (
    <div className="surface-raised grid gap-2 rounded-xl p-3">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-success">Public permanent URL</span>
        <a
          href={fullUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Open <Icon name="external-link" className="size-3!" />
        </a>
      </div>
      <div className="surface-sunken flex items-center gap-1.5 rounded-lg py-1 pr-1 pl-2.5">
        <p className="min-w-0 flex-1 truncate font-mono text-xs" title={fullUrl}>
          {fullUrl}
        </p>
        <Button variant="ghost" size="icon-xs" aria-label="Copy public URL" onClick={copy}>
          <Icon name="copy" size="xs" />
        </Button>
      </div>
      <Button className="w-full" onClick={copy}>
        <Icon name="copy" /> Copy public URL
      </Button>
    </div>
  )
}

/** Selected file inspector: preview, expiring or public share controls, metadata, and actions. */
function FileDetails({
  item,
  onClose,
  onRename,
  onMove,
  onDelete,
  onPreview,
}: {
  item: StorageItem
  onClose: () => void
  onRename: () => void
  onMove: () => void
  onDelete: () => void
  onPreview: () => void
}) {
  const kind = kindOf(item)
  const createLink = useCreateLink()
  const [expiry, setExpiry] = React.useState<LinkExpiry>("1d")
  const [link, setLink] = React.useState<{ url: string; expiresAt: string } | null>(null)
  const [downloading, setDownloading] = React.useState(false)

  const share = async (expiresIn: LinkExpiry) => {
    try {
      const created = await createLink.mutateAsync({ path: item.path, expiresIn })
      const url = resolveShareUrl(created.url)
      setLink({ ...created, url })
      await navigator.clipboard.writeText(url)
      notify.success("Link copied", { description: `Works until ${expiryFormat.format(new Date(created.expiresAt))}.` })
    } catch (caught) {
      notify.error(caught, { title: "Couldn't create a link" })
    }
  }

  const download = async () => {
    setDownloading(true)
    try {
      await downloadStorageFile(item)
    } catch (caught) {
      notify.error(caught, { title: "Couldn't start the download" })
    } finally {
      setDownloading(false)
    }
  }

  const facts: [string, React.ReactNode][] = [
    [
      "Size",
      <span key="s" className="font-mono" title={`${item.size.toLocaleString()} bytes`}>
        {formatBytes(item.size)}
      </span>,
    ],
    ["Type", item.contentType ?? typeLabel(item)],
    [
      "Path",
      <button
        key="p"
        type="button"
        title="Copy storage path"
        onClick={() => void navigator.clipboard.writeText(item.path).then(() => notify.success("Path copied")).catch(() => {})}
        className="inline-flex max-w-full items-center gap-1 truncate font-mono text-xs hover:text-brand-ink"
      >
        <span className="truncate">{item.path}</span>
        <Icon name="copy" className="size-3 shrink-0 text-muted-foreground" />
      </button>,
    ],
    ["Modified", <span key="m" title={new Date(item.updatedAt).toLocaleString()}>{formatRelativeTime(item.updatedAt)}</span>],
    ["Added", <span key="a" title={new Date(item.createdAt).toLocaleString()}>{formatRelativeTime(item.createdAt)}</span>],
  ]

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm">
      <div className="workspace-grid surface-band -mx-4 -mt-4 flex items-center gap-2.5 rounded-t-2xl border-b border-border/65 p-4">
        <span className="surface-raised grid size-9 shrink-0 place-items-center rounded-lg text-brand-ink">
          <Icon name={kindMeta[kind].icon} size="xs" />
        </span>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <p className="text-sm font-medium break-all">{item.name}</p>
          {item.public ? (
            <p className="flex items-center gap-1.5 text-xs text-success">
              <Icon name="network" size="xs" /> Public access
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Icon name="lock" size="xs" /> Private file
            </p>
          )}
        </div>
        <Button variant="ghost" size="icon-xs" aria-label="Close details" onClick={onClose} className="-mt-0.5 -mr-1">
          <Icon name="x" />
        </Button>
      </div>

      <div className="grid min-w-0 gap-2">
        <FilePreview item={item} />
        {previewKindOf(item) !== "none" && (
          <Button variant="outline" size="xs" onClick={onPreview} className="w-full">
            <Icon name="scan-search" /> Expand preview
          </Button>
        )}
      </div>

      {/* Share section */}
      {item.publicUrl ? (
        <PublicAddress url={item.publicUrl} />
      ) : (
        <div className="surface-band grid gap-2.5 rounded-xl border border-border/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium">Share link</span>
            <Segmented
              label="Link expiration"
              size="sm"
              value={expiry}
              onChange={setExpiry}
              options={linkExpiries.map((e) => ({ value: e.value, label: e.shortLabel }))}
            />
          </div>
          <Button className="w-full" loading={createLink.isPending} onClick={() => void share(expiry)}>
            {!createLink.isPending && <Icon name="link" />}
            Copy {linkExpiries.find((e) => e.value === expiry)?.label} link
          </Button>
          {link && (
            <div className="surface-sunken grid gap-1.5 rounded-lg p-2.5">
              <div className="flex items-center gap-1.5">
                <p className="min-w-0 flex-1 truncate font-mono text-xs" title={link.url}>
                  {link.url}
                </p>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Copy link again"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(link.url)
                      .then(() => notify.success("Link copied"))
                      .catch(() => {})
                  }
                >
                  <Icon name="copy" size="xs" />
                </Button>
                <a
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open shared link"
                  className={buttonVariants({ variant: "ghost", size: "icon-xs" })}
                >
                  <Icon name="external-link" size="xs" />
                </a>
              </div>
              <p className="text-[0.6875rem] text-muted-foreground">
                Expires {expiryFormat.format(new Date(link.expiresAt))}
              </p>
            </div>
          )}
        </div>
      )}

      <dl className="grid gap-2 border-y border-border/70 py-3 text-xs">
        {facts.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4">
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate text-right">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-2 pt-1">
        <Button variant="outline" className="w-full" loading={downloading} onClick={() => void download()} disabled={createLink.isPending}>
          {!downloading && <Icon name="download" />}
          Download
        </Button>
        <div className="grid grid-cols-3 gap-1.5 [&_button]:px-1">
          <Button variant="ghost" size="sm" onClick={onRename}>
            <Icon name="feather" /> Rename
          </Button>
          <Button variant="ghost" size="sm" onClick={onMove}>
            <Icon name="folder" /> Move
          </Button>
          <Button variant="ghost" size="sm" onClick={onDelete} className="text-destructive hover:text-destructive">
            <Icon name="trash" /> Delete
          </Button>
        </div>
      </div>
    </div>
  )
}

function BrowserSkeleton({ view }: { view: "grid" | "list" }) {
  if (view === "list") {
    return (
      <div className="grid gap-px overflow-hidden rounded-2xl border border-border/70 bg-card" aria-busy="true">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex items-center gap-3 px-4 py-3">
            <Skeleton className="size-8 rounded-lg" />
            <Skeleton className="h-3.5 w-48" />
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="grid grid-cols-2 gap-3 @min-[530px]:grid-cols-3 @min-[760px]:grid-cols-4 @min-[1050px]:grid-cols-5" aria-busy="true">
      {Array.from({ length: 8 }, (_, i) => (
        <Skeleton key={i} className="aspect-[4/3] rounded-xl" />
      ))}
    </div>
  )
}

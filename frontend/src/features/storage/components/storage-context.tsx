"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"

import { cn } from "@/lib/utils"
import { formatBytes } from "@/lib/format"
import { ApiError, apiFetch } from "@/lib/api-client"
import { useUsage } from "@/features/usage/usage"
import { kindMeta, kindOf, storageItemSchema, storageKeys, uniqueName, uploadFile, type StorageList } from "@/features/storage/storage"
import { errorMessage, notify } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"

/**
 * Storage's shared state for the page: the folder being viewed, the upload queue (files and dropped
 * folder trees, with automatic collision avoidance + retry), and the "New folder" dialog's state.
 */

type UploadStatus = "queued" | "uploading" | "done" | "failed" | "cancelled"
type Upload = {
  id: string
  file: File
  folder: string
  targetName: string
  status: UploadStatus
  progress: number
  error?: string
  savedAs?: string
}

type StorageContext = {
  path: string
  upload: (files: readonly File[], folder?: string) => void
  uploadDroppedItems: (items: DataTransferItemList, baseFolder?: string) => Promise<void>
  pickFiles: () => void
  pickFolder: () => void
  newFolderOpen: boolean
  setNewFolderOpen: (open: boolean) => void
}

const Context = React.createContext<StorageContext | null>(null)

export function useStorage() {
  const context = React.useContext(Context)
  if (!context) throw new Error("useStorage must be used inside <StorageProvider>")
  return context
}

// Serialize uploads one at a time so concurrent PUTs never race workspace quota transactions on the backend.
const CONCURRENCY = 1

/** The folder in view, from the URL: /dashboard/storage/assets/logos → "assets/logos". */
function useFolderPath() {
  const pathname = usePathname()
  const rest = pathname.startsWith("/dashboard/storage") ? pathname.slice("/dashboard/storage".length).replace(/^\//, "") : ""
  return rest ? rest.split("/").map((part) => decodeURIComponent(part)).join("/") : ""
}

type DroppedEntry = { file: File; folder: string }

async function readDirectoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = []
  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (batch.length === 0) break
    all.push(...batch)
  }
  return all
}

async function collectEntryFiles(entry: FileSystemEntry, parentFolder: string, out: DroppedEntry[], folders: Set<string>): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
    out.push({ file, folder: parentFolder })
    return
  }
  if (entry.isDirectory) {
    const nextFolder = parentFolder ? `${parentFolder}/${entry.name}` : entry.name
    folders.add(nextFolder)
    const children = await readDirectoryEntries((entry as FileSystemDirectoryEntry).createReader())
    for (const child of children) {
      await collectEntryFiles(child, nextFolder, out, folders)
    }
  }
}

/** Lives in the Storage layout, so uploads (and their tray) carry on while you change folders. */
export function StorageProvider({ children }: { children: React.ReactNode }) {
  const path = useFolderPath()
  const queryClient = useQueryClient()
  const { data: usage } = useUsage()
  const [uploads, setUploads] = React.useState<Upload[]>([])
  const [newFolderOpen, setNewFolderOpen] = React.useState(false)
  const controllers = React.useRef(new Map<string, AbortController>())
  /** Each attempt starts once, even when effects run twice (development). */
  const started = React.useRef(new Set<string>())
  const inputRef = React.useRef<HTMLInputElement>(null)
  const folderInputRef = React.useRef<HTMLInputElement>(null)

  const patch = (id: string, next: Partial<Upload>) => setUploads((list) => list.map((u) => (u.id === id ? { ...u, ...next } : u)))

  // Refresh the lists once a burst of uploads settles, not after every file.
  const refreshTimer = React.useRef<number | undefined>(undefined)
  const refresh = React.useCallback(() => {
    window.clearTimeout(refreshTimer.current)
    refreshTimer.current = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: storageKeys.all })
      void queryClient.invalidateQueries({ queryKey: ["usage"] })
    }, 300)
  }, [queryClient])

  const run = React.useCallback(
    async (item: Upload) => {
      const controller = new AbortController()
      controllers.current.set(item.id, controller)
      patch(item.id, { status: "uploading", progress: 0, error: undefined })
      try {
        const target = item.folder ? `${item.folder}/${item.targetName}` : item.targetName
        const saved = await uploadFile(target, item.file, (progress) => patch(item.id, { progress }), controller.signal)
        patch(item.id, {
          status: "done",
          progress: 1,
          savedAs: saved.name !== item.file.name ? saved.name : undefined,
        })
        refresh()
      } catch (caught) {
        if (caught instanceof DOMException && caught.name === "AbortError") patch(item.id, { status: "cancelled" })
        else patch(item.id, { status: "failed", error: errorMessage(caught) })
      } finally {
        controllers.current.delete(item.id)
      }
    },
    [refresh]
  )

  // The queue: keep up to CONCURRENCY uploads running.
  React.useEffect(() => {
    const running = uploads.filter((u) => u.status === "uploading").length
    const next = uploads.filter((u) => u.status === "queued").slice(0, Math.max(0, CONCURRENCY - running))
    for (const item of next) {
      const attempt = `${item.id}:${item.status}:${item.error ?? ""}`
      if (started.current.has(attempt)) continue
      started.current.add(attempt)
      void run(item)
    }
  }, [uploads, run])

  const queueEntries = React.useCallback(
    (entries: readonly DroppedEntry[]) => {
      if (entries.length === 0) return
      const limit = usage?.limits.find((l) => l.id === "object_storage")
      const total = entries.reduce((sum, entry) => sum + entry.file.size, 0)
      if (limit && limit.used + total > limit.limit) {
        notify.error(
          new Error(
            `${entries.length === 1 ? "This file needs" : "These files need"} ${formatBytes(total)}, and ${formatBytes(Math.max(0, limit.limit - limit.used))} is left on your plan.`
          ),
          { title: "Not enough space" }
        )
        return
      }

      setUploads((existing) => {
        const activeOrFailed = existing.filter((u) => u.status === "uploading" || u.status === "queued" || u.status === "failed")
        // Track taken names per destination folder across cached directory contents + queued uploads.
        const takenByFolder = new Map<string, Set<string>>()
        const takenSet = (folder: string) => {
          let set = takenByFolder.get(folder)
          if (!set) {
            const cached = queryClient.getQueryData<StorageList>(storageKeys.list(folder))
            set = new Set((cached?.items ?? []).map((i) => i.name))
            for (const u of activeOrFailed) {
              if (u.folder === folder) set.add(u.targetName)
            }
            takenByFolder.set(folder, set)
          }
          return set
        }

        const queued: Upload[] = entries.map(({ file, folder }) => {
          const taken = takenSet(folder)
          const targetName = uniqueName(file.name, taken)
          taken.add(targetName)
          return {
            id: crypto.randomUUID(),
            file,
            folder,
            targetName,
            status: "queued",
            progress: 0,
            savedAs: targetName !== file.name ? targetName : undefined,
          }
        })

        return [...activeOrFailed, ...queued]
      })
    },
    [queryClient, usage]
  )

  const ensureFolders = React.useCallback(
    async (folderPaths: Iterable<string>) => {
      const sorted = [...folderPaths].sort((a, b) => a.split("/").length - b.split("/").length)
      for (const folderPath of sorted) {
        if (!folderPath) continue
        try {
          await apiFetch("/v1/storage/folders", { method: "POST", json: { path: folderPath }, schema: storageItemSchema })
        } catch (caught) {
          // 409 means the folder already exists — safe to upload directly inside it.
          if (!(caught instanceof ApiError && caught.status === 409)) throw caught
        }
      }
      if (sorted.length > 0) refresh()
    },
    [refresh]
  )

  const upload = React.useCallback(
    (files: readonly File[], folder = path) => {
      if (files.length === 0) return
      // Support relative paths from <input webkitdirectory /> uploads when present.
      const withFolders = files.some((f) => f.webkitRelativePath)
      if (withFolders) {
        const foldersToCreate = new Set<string>()
        const entries: DroppedEntry[] = []
        for (const file of files) {
          const rel = file.webkitRelativePath
          const parts = rel ? rel.split("/").filter(Boolean) : []
          const subFolder = parts.length > 1 ? parts.slice(0, -1).join("/") : ""
          const targetFolder = [folder, subFolder].filter(Boolean).join("/")
          if (subFolder) {
            const segments = subFolder.split("/")
            for (let i = 1; i <= segments.length; i++) {
              foldersToCreate.add([folder, ...segments.slice(0, i)].filter(Boolean).join("/"))
            }
          }
          entries.push({ file, folder: targetFolder })
        }
        void ensureFolders(foldersToCreate)
          .then(() => queueEntries(entries))
          .catch((caught) => notify.error(caught, { title: "Couldn't create folders for upload" }))
        return
      }
      queueEntries(files.map((file) => ({ file, folder })))
    },
    [ensureFolders, path, queueEntries]
  )

  const uploadDroppedItems = React.useCallback(
    async (dataItems: DataTransferItemList, baseFolder = path) => {
      const rawEntries = [...dataItems].map((d) => d.webkitGetAsEntry?.() ?? null).filter((e): e is FileSystemEntry => e != null)
      if (rawEntries.length === 0) return
      const entries: DroppedEntry[] = []
      const foldersToCreate = new Set<string>()
      for (const entry of rawEntries) {
        await collectEntryFiles(entry, baseFolder, entries, foldersToCreate)
      }
      if (foldersToCreate.size > 0) {
        try {
          await ensureFolders(foldersToCreate)
        } catch (caught) {
          notify.error(caught, { title: "Couldn't create folders for upload" })
          return
        }
      }
      queueEntries(entries)
    },
    [ensureFolders, path, queueEntries]
  )

  const context = React.useMemo<StorageContext>(
    () => ({
      path,
      upload,
      uploadDroppedItems,
      pickFiles: () => inputRef.current?.click(),
      pickFolder: () => folderInputRef.current?.click(),
      newFolderOpen,
      setNewFolderOpen,
    }),
    [path, upload, uploadDroppedItems, newFolderOpen]
  )

  return (
    <Context.Provider value={context}>
      {children}
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          upload([...(e.target.files ?? [])])
          e.target.value = ""
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        onChange={(e) => {
          upload([...(e.target.files ?? [])])
          e.target.value = ""
        }}
      />
      <UploadTray
        uploads={uploads}
        onCancel={(id) => {
          const controller = controllers.current.get(id)
          if (controller) controller.abort()
          else patch(id, { status: "cancelled" })
        }}
        onRetry={(id) => {
          for (const key of started.current) if (key.startsWith(`${id}:`)) started.current.delete(key)
          patch(id, { status: "queued", progress: 0, error: undefined })
        }}
        onRetryFailed={() => {
          setUploads((list) =>
            list.map((u) => {
              if (u.status !== "failed") return u
              for (const key of started.current) if (key.startsWith(`${u.id}:`)) started.current.delete(key)
              return { ...u, status: "queued", progress: 0, error: undefined }
            })
          )
        }}
        onCancelAll={() => {
          controllers.current.forEach((c) => c.abort())
          setUploads((list) => list.map((u) => (u.status === "queued" ? { ...u, status: "cancelled" } : u)))
        }}
        onClear={() => setUploads([])}
      />
    </Context.Provider>
  )
}

// ── The tray ───────────────────────────────────────────────────────────────────────

function UploadTray({
  uploads,
  onCancel,
  onRetry,
  onRetryFailed,
  onCancelAll,
  onClear,
}: {
  uploads: Upload[]
  onCancel: (id: string) => void
  onRetry: (id: string) => void
  onRetryFailed: () => void
  onCancelAll: () => void
  onClear: () => void
}) {
  const [collapsed, setCollapsed] = React.useState(false)
  if (uploads.length === 0) return null

  const active = uploads.filter((u) => u.status === "uploading" || u.status === "queued")
  const done = uploads.filter((u) => u.status === "done").length
  const failed = uploads.filter((u) => u.status === "failed").length
  const nonCancelled = uploads.filter((u) => u.status !== "cancelled")
  const totalBytes = nonCancelled.reduce((sum, u) => sum + u.file.size, 0)
  const sentBytes = nonCancelled.reduce((sum, u) => sum + u.file.size * u.progress, 0)
  const overall = totalBytes ? sentBytes / totalBytes : done === nonCancelled.length ? 1 : 0

  const cancelled = uploads.length - nonCancelled.length
  const title = active.length
    ? `Uploading ${active.length} ${active.length === 1 ? "file" : "files"}`
    : failed
      ? `${failed} ${failed === 1 ? "upload" : "uploads"} failed`
      : done ? `${done} ${done === 1 ? "file" : "files"} uploaded` : "Uploads cancelled"

  return (
    <section
      aria-label="Uploads"
      className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 w-[min(25rem,calc(100vw-2rem))] motion-safe:animate-in overflow-hidden rounded-2xl border border-border/80 bg-card shadow-2xl duration-300 fade-in slide-in-from-bottom-2 ease-out-expo"
    >
      <header className="workspace-grid surface-band flex items-center gap-2 px-3 py-3">
        <span
          className={cn(
            "surface-raised grid size-9 shrink-0 place-items-center rounded-xl",
            active.length ? "text-brand-ink" : failed ? "text-destructive" : done ? "text-success" : "text-muted-foreground"
          )}
        >
          <Icon name={active.length ? "upload" : failed ? "circle-alert" : done ? "check" : "x"} size="sm" />
        </span>
        <div className="grid min-w-0 flex-1">
          <p role="status" aria-live="polite" className="truncate text-sm font-medium">
            {title}
          </p>
          {active.length > 0 ? (
            <p className="text-xs text-muted-foreground tabular-nums">
              {Math.round(overall * 100)}% · {formatBytes(sentBytes)} of {formatBytes(totalBytes)}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground tabular-nums">
              {cancelled ? `${cancelled} cancelled` : `${done} of ${nonCancelled.length} completed`}
            </p>
          )}
        </div>
        {failed > 0 && active.length === 0 && (
          <Button variant="outline" size="xs" onClick={onRetryFailed}>
            Retry
          </Button>
        )}
        <Button variant="ghost" size="icon-xs" aria-expanded={!collapsed} aria-label={collapsed ? "Show uploads" : "Hide uploads"} onClick={() => setCollapsed((c) => !c)}>
          <Icon name="chevron-down" className={cn("transition-transform", collapsed && "rotate-180")} />
        </Button>
        {active.length ? (
          <Button variant="ghost" size="xs" onClick={onCancelAll}>
            Cancel
          </Button>
        ) : (
          <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClear}>
            <Icon name="x" />
          </Button>
        )}
      </header>
      {active.length > 0 && (
        <div role="progressbar" aria-label="Upload progress" aria-valuenow={Math.round(overall * 100)} className="h-1.5 bg-foreground/10 [mask-image:repeating-linear-gradient(90deg,black_0_5px,transparent_5px_7px)]">
          <div className="metal-brand h-full transition-[width] duration-300" style={{ width: `${overall * 100}%` }} />
        </div>
      )}
      {!collapsed && (
        <ul className="max-h-[min(18rem,50dvh)] divide-y divide-border/50 overflow-y-auto border-t border-border/60 bg-background/40">
          {uploads.map((u) => (
            <UploadRow key={u.id} upload={u} onCancel={() => onCancel(u.id)} onRetry={() => onRetry(u.id)} />
          ))}
        </ul>
      )}
    </section>
  )
}

function UploadRow({ upload, onCancel, onRetry }: { upload: Upload; onCancel: () => void; onRetry: () => void }) {
  const kind = kindOf({ kind: "file", name: upload.targetName, contentType: upload.file.type || null })
  const where = upload.folder ? `/${upload.folder}` : "Storage"
  let detail: React.ReactNode
  switch (upload.status) {
    case "queued":
      detail = `Queued · ${formatBytes(upload.file.size)} → ${where}`
      break
    case "uploading":
      detail = `${Math.round(upload.progress * 100)}% · ${formatBytes(upload.file.size * upload.progress)} / ${formatBytes(upload.file.size)}`
      break
    case "done":
      detail = upload.savedAs ? `Saved as ${upload.savedAs} in ${where}` : `Uploaded to ${where}`
      break
    case "failed":
      detail = <span className="text-destructive">{upload.error ?? "Upload failed."}</span>
      break
    case "cancelled":
      detail = "Cancelled"
      break
  }
  return (
    <li className="flex items-center gap-3 px-3.5 py-2.5">
      <span className="surface-sunken grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground">
        <Icon name={kindMeta[kind].icon} size="xs" />
      </span>
      <div className="grid min-w-0 flex-1 gap-1">
        <p className={cn("truncate text-sm", upload.status === "cancelled" && "text-muted-foreground line-through")}>{upload.targetName}</p>
        {upload.status === "uploading" && (
          <div className="h-1 overflow-hidden rounded-full bg-foreground/10">
            <div className="h-full rounded-full bg-brand transition-[width] duration-200" style={{ width: `${upload.progress * 100}%` }} />
          </div>
        )}
        <p className={cn("text-xs text-muted-foreground tabular-nums", upload.status === "failed" ? "break-words" : "truncate")}>{detail}</p>
      </div>
      {(upload.status === "uploading" || upload.status === "queued") && (
        <Button variant="ghost" size="icon-xs" aria-label={`Cancel ${upload.targetName}`} onClick={onCancel}>
          <Icon name="x" />
        </Button>
      )}
      {upload.status === "failed" && (
        <Button variant="outline" size="xs" onClick={onRetry}>
          Retry
        </Button>
      )}
      {upload.status === "done" && <Icon name="check" size="sm" className="shrink-0 text-success" />}
    </li>
  )
}

import { keepPreviousData, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"

import { ApiError, API_URL, apiFetch } from "@/lib/api-client"
import type { IconName } from "@/components/shared/icon"

/**
 * Storage: one private drive per workspace, organised in folders. Files are private; sharing is
 * by links that expire — or a folder is made public (website images, downloads) and its files get
 * a permanent address. The backend serves these endpoints under /v1.
 *
 *   GET   /v1/storage/list?path=assets/logos       → { path, items, public, publicFrom }
 *   GET   /v1/storage/search?q=logo                → { items } across the whole drive
 *   POST  /v1/storage/links  { path, expiresIn }   → { url, expiresAt }
 *   GET   /v1/storage/folders                      → { folders: string[] }
 *   POST  /v1/storage/folders  { path }            → StorageItem
 *   POST  /v1/storage/uploads  { path, size, contentType } → { uploadUrl }
 *   PATCH /v1/storage/items  { path, name?, public? }      → StorageItem
 *   GET   /v1/storage/preview?path=                → { url, text, truncated }
 *   GET   /v1/storage/download?path=               → bytes
 *   POST  /v1/storage/move  { paths, to }          → { moved }
 *   POST  /v1/storage/delete  { paths }            → { deleted }
 *
 * Paths have no leading slash; "" is the top of the drive.
 */

export function resolveApiUrl(path: string): string {
  if (/^(https?:|blob:|data:)/i.test(path)) return path
  if (!API_URL) return path
  const normalized = API_URL.endsWith("/v1") && path.startsWith("/v1/") ? path.slice(3) : path
  return `${API_URL}${normalized}`
}

export function resolveShareUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url
  const resolved = resolveApiUrl(url)
  if (/^https?:\/\//i.test(resolved)) return resolved
  return typeof window !== "undefined" ? new URL(resolved, window.location.origin).href : resolved
}

export const storageItemSchema = z.object({
  kind: z.enum(["folder", "file"]),
  name: z.string(),
  /** Full path from the top of the drive, e.g. "assets/logos/logo.svg". */
  path: z.string(),
  /** Bytes; for a folder, everything inside it. */
  size: z.number(),
  /** Files only: MIME type. */
  contentType: z.string().nullable().default(null),
  /** Folders only: direct children. */
  items: z.number().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Images only: a small thumbnail URL. */
  thumbnailUrl: z.string().nullable().default(null),
  /** Folders: made public. Files: inside a public folder (inherited). */
  public: z.boolean().default(false),
  /** Files in a public folder: their permanent address. */
  publicUrl: z.string().nullable().default(null),
})
export type StorageItem = z.infer<typeof storageItemSchema>

export const storageListSchema = z.object({
  path: z.string(),
  items: z.array(storageItemSchema),
  /** This folder's files are public: it, or a folder above it, was made public. */
  public: z.boolean(),
  /** The folder that made it public ("" never — the top of the drive can't be public). */
  publicFrom: z.string().nullable(),
})
export type StorageList = z.infer<typeof storageListSchema>

export const storageLinkSchema = z.object({ url: z.string(), expiresAt: z.string() })
export type LinkExpiry = "1h" | "1d" | "7d"
export const linkExpiries: { value: LinkExpiry; label: string; shortLabel: string }[] = [
  { value: "1h", label: "1 hour", shortLabel: "1h" },
  { value: "1d", label: "1 day", shortLabel: "24h" },
  { value: "7d", label: "7 days", shortLabel: "7d" },
]

export const storageKeys = {
  all: ["storage"] as const,
  list: (path: string) => [...storageKeys.all, "list", path] as const,
  search: (q: string) => [...storageKeys.all, "search", q] as const,
}

export const storageListQuery = (path: string) =>
  queryOptions({
    queryKey: storageKeys.list(path),
    queryFn: () => apiFetch(`/v1/storage/list?path=${encodeURIComponent(path)}`, { schema: storageListSchema }),
  })

export function useStorageList(path: string) {
  return useQuery(storageListQuery(path))
}

export function useStorageSearch(q: string) {
  return useQuery({
    queryKey: storageKeys.search(q),
    queryFn: () => apiFetch(`/v1/storage/search?q=${encodeURIComponent(q)}`, { schema: z.object({ items: z.array(storageItemSchema) }) }),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
  })
}

/** A link to one private file that stops working after `expiresIn`. */
export function useCreateLink() {
  return useMutation({
    mutationFn: (input: { path: string; expiresIn: LinkExpiry }) => apiFetch("/v1/storage/links", { method: "POST", json: input, schema: storageLinkSchema }),
  })
}

// ── What a file is, for icons, labels, filters and previews ──────────────────────

export type FileKind = "folder" | "image" | "video" | "audio" | "pdf" | "document" | "code" | "data" | "archive" | "other"
export type StorageFilter = "all" | "folder" | "image" | "media" | "code" | "document" | "archive"

export const storageFilters: { value: StorageFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "folder", label: "Folders" },
  { value: "image", label: "Images" },
  { value: "media", label: "Video & audio" },
  { value: "code", label: "Code & data" },
  { value: "document", label: "Docs & PDF" },
  { value: "archive", label: "Archives" },
]

export function matchesFilter(item: StorageItem, filter: StorageFilter): boolean {
  if (filter === "all") return true
  const kind = kindOf(item)
  switch (filter) {
    case "folder":
      return kind === "folder"
    case "image":
      return kind === "image"
    case "media":
      return kind === "video" || kind === "audio"
    case "code":
      return kind === "code" || kind === "data"
    case "document":
      return kind === "pdf" || kind === "document"
    case "archive":
      return kind === "archive"
  }
}

export function kindOf(item: Pick<StorageItem, "kind" | "name" | "contentType">): FileKind {
  if (item.kind === "folder") return "folder"
  const type = (item.contentType ?? "").toLowerCase()
  const lowerName = item.name.toLowerCase()
  const ext = lowerName.includes(".") ? lowerName.split(".").pop() ?? "" : ""
  if (type.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "ico", "bmp", "tiff", "heic"].includes(ext)) return "image"
  if (type.startsWith("video/") || ["mp4", "webm", "mov", "mkv", "avi", "m4v"].includes(ext)) return "video"
  if (type.startsWith("audio/") || ["mp3", "wav", "ogg", "flac", "aac", "m4a"].includes(ext)) return "audio"
  if (type === "application/pdf" || ext === "pdf") return "pdf"
  if (["zip", "gz", "tgz", "tar", "rar", "7z", "bz2", "xz"].includes(ext)) return "archive"
  if (["csv", "tsv", "json", "jsonl", "ndjson", "xml", "yaml", "yml", "sql", "parquet", "toml", "ini"].includes(ext) || /json|xml|yaml/.test(type)) return "data"
  if (
    ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "go", "php", "html", "htm", "css", "scss", "sh", "bash", "zsh", "md", "mdx", "txt", "log", "env", "rs", "rb", "java", "c", "cpp", "h", "hpp", "graphql", "gql", "prisma", "lock"].includes(ext) ||
    type.startsWith("text/") ||
    lowerName === "dockerfile" ||
    lowerName.startsWith(".env") ||
    lowerName === ".gitignore"
  ) {
    return "code"
  }
  if (["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "rtf", "pages", "numbers", "key"].includes(ext)) return "document"
  return "other"
}

export const kindMeta: Record<FileKind, { label: string; icon: IconName }> = {
  folder: { label: "Folder", icon: "folder" },
  image: { label: "Image", icon: "image" },
  video: { label: "Video", icon: "play" },
  audio: { label: "Audio", icon: "play" },
  pdf: { label: "PDF", icon: "file-text" },
  document: { label: "Document", icon: "file-text" },
  code: { label: "Code", icon: "file-code" },
  data: { label: "Data", icon: "database" },
  archive: { label: "Archive", icon: "file-archive" },
  other: { label: "File", icon: "file" },
}

/** "PNG", "MP4", "Folder" — short type for lists. */
export function typeLabel(item: StorageItem) {
  if (item.kind === "folder") return "Folder"
  const ext = item.name.includes(".") ? item.name.split(".").pop()!.toUpperCase() : null
  return ext || kindMeta[kindOf(item)].label
}

/** Sort keys; folders always come first. */
export type StorageSort = "name" | "-updated" | "-size" | "type"
export type SortDirection = "asc" | "desc"

export const storageSorts: { value: StorageSort; label: string; defaultDir: SortDirection }[] = [
  { value: "name", label: "Name", defaultDir: "asc" },
  { value: "-updated", label: "Last modified", defaultDir: "desc" },
  { value: "-size", label: "Size", defaultDir: "desc" },
  { value: "type", label: "Type", defaultDir: "asc" },
]

export function defaultDirectionForSort(sort: StorageSort): SortDirection {
  return storageSorts.find((s) => s.value === sort)?.defaultDir ?? "asc"
}

export function sortItems(items: readonly StorageItem[], sort: StorageSort, direction?: SortDirection) {
  const dir = direction ?? defaultDirectionForSort(sort)
  const sign = dir === "asc" ? 1 : -1
  const by: Record<StorageSort, (a: StorageItem, b: StorageItem) => number> = {
    name: (a, b) => sign * a.name.localeCompare(b.name, undefined, { numeric: true }),
    "-updated": (a, b) => sign * a.updatedAt.localeCompare(b.updatedAt),
    "-size": (a, b) => sign * (a.size - b.size),
    type: (a, b) => sign * (typeLabel(a).localeCompare(typeLabel(b)) || a.name.localeCompare(b.name, undefined, { numeric: true })),
  }
  return [...items].sort((a, b) => (a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : by[sort](a, b)))
}

// ── Changing things ─────────────────────────────────────────────────────────────────

/** After any change: the folder lists, search results and the usage figures. */
function useInvalidateStorage() {
  const queryClient = useQueryClient()
  return () => Promise.all([queryClient.invalidateQueries({ queryKey: storageKeys.all }), queryClient.invalidateQueries({ queryKey: ["usage"] })])
}

export function useFolders(enabled = true) {
  return useQuery({
    queryKey: [...storageKeys.all, "folders"],
    queryFn: () => apiFetch("/v1/storage/folders", { schema: z.object({ folders: z.array(z.string()) }) }),
    enabled,
  })
}

export function useCreateFolder() {
  const invalidate = useInvalidateStorage()
  return useMutation({
    mutationFn: (path: string) => apiFetch("/v1/storage/folders", { method: "POST", json: { path }, schema: storageItemSchema }),
    onSuccess: invalidate,
  })
}

export const storagePreviewSchema = z.object({
  /** A short-lived URL for images, video, audio and PDFs; null when there's nothing to show. */
  url: z.string().nullable().default(null),
  /** The text of text-like files (code, CSV, JSON, Markdown), up to a limit. */
  text: z.string().nullable().default(null),
  truncated: z.boolean().default(false),
})
export type StoragePreview = z.infer<typeof storagePreviewSchema>

export function useStoragePreview(item: StorageItem | null) {
  return useQuery({
    queryKey: [...storageKeys.all, "preview", item?.path ?? "", item?.updatedAt ?? ""],
    queryFn: () => apiFetch(`/v1/storage/preview?path=${encodeURIComponent(item!.path)}`, { schema: storagePreviewSchema }),
    enabled: item != null && item.kind === "file",
    staleTime: 10 * 60_000,
  })
}

/** Download raw bytes (for direct save or binary preview fallback). */
export async function fetchStorageBlob(path: string, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(resolveApiUrl(`/v1/storage/download?path=${encodeURIComponent(path)}`), {
    credentials: "include",
    signal,
  })
  if (!res.ok) throw new ApiError(res.status, null, `Download failed (${res.status})`)
  return res.blob()
}

export async function downloadStorageFile(item: Pick<StorageItem, "path" | "name">) {
  const blob = await fetchStorageBlob(item.path)
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = item.name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Make a folder public (its files get permanent addresses) or private again. */
export function useSetPublic() {
  const invalidate = useInvalidateStorage()
  return useMutation({
    mutationFn: (input: { path: string; public: boolean }) => apiFetch("/v1/storage/items", { method: "PATCH", json: input, schema: storageItemSchema }),
    onSuccess: invalidate,
  })
}

export function useRenameItem() {
  const invalidate = useInvalidateStorage()
  return useMutation({
    mutationFn: (input: { path: string; name: string }) => apiFetch("/v1/storage/items", { method: "PATCH", json: input, schema: storageItemSchema }),
    onSuccess: invalidate,
  })
}

export function useMoveItems() {
  const invalidate = useInvalidateStorage()
  return useMutation({
    mutationFn: (input: { paths: string[]; to: string }) => apiFetch("/v1/storage/move", { method: "POST", json: input, schema: z.object({ moved: z.number() }) }),
    onSuccess: invalidate,
  })
}

export function useDeleteItems() {
  const invalidate = useInvalidateStorage()
  return useMutation({
    mutationFn: (paths: string[]) => apiFetch("/v1/storage/delete", { method: "POST", json: { paths }, schema: z.object({ deleted: z.number() }) }),
    onSuccess: invalidate,
  })
}

/** A name for a file or folder: not empty, no slashes, not "." or "..". */
export function nameProblem(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed) return "Enter a name."
  if (trimmed.includes("/")) return "Names can't contain “/”."
  if (trimmed === "." || trimmed === "..") return "That name isn't allowed."
  if (trimmed.length > 200) return "200 characters at most."
  return null
}

/** "logo.png" taken in this folder → "logo (1).png", then "logo (2).png"… */
export function uniqueName(name: string, taken: ReadonlySet<string>) {
  if (!taken.has(name)) return name
  const dot = name.lastIndexOf(".")
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""]
  for (let n = 1; ; n++) {
    const candidate = `${base} (${n})${ext}`
    if (!taken.has(candidate)) return candidate
  }
}

// ── Uploading ───────────────────────────────────────────────────────────────────────

/**
 * Upload one file: ask for an upload URL, then PUT the bytes there with progress. Rejects with an
 * ApiError (e.g. 413, not enough space) or an AbortError when cancelled. Progress is always real:
 * it comes from the browser's XHR upload events.
 */
export async function uploadFile(path: string, file: File, onProgress: (ratio: number) => void, signal: AbortSignal): Promise<StorageItem> {
  const { uploadUrl } = await apiFetch("/v1/storage/uploads", {
    method: "POST",
    json: { path, size: file.size, contentType: file.type || "application/octet-stream" },
    schema: z.object({ uploadUrl: z.string() }),
    signal,
  })

  return new Promise<StorageItem>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", resolveApiUrl(uploadUrl))
    xhr.withCredentials = true
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream")
    xhr.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total)
    xhr.onload = () => {
      let body: unknown = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) {
        const result = storageItemSchema.safeParse(body)
        if (!result.success) {
          reject(new Error("Upload status unknown. Check the folder before retrying."))
          return
        }
        onProgress(1)
        resolve(result.data)
      } else reject(new ApiError(xhr.status, body))
    }
    xhr.onerror = () => reject(new TypeError("Network error"))
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"))
    signal.addEventListener("abort", () => xhr.abort(), { once: true })
    xhr.send(file)
  })
}

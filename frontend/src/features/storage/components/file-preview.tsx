"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { fetchStorageBlob, kindMeta, kindOf, resolveApiUrl, typeLabel, useStoragePreview, type StorageItem } from "@/features/storage/storage"
import { CodeEditor } from "@/components/code-editor/code-editor"
import { notify } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * A file, shown the way it should be read: images as pictures, video and audio with players,
 * PDFs in a frame, CSV/TSV as a table, and code, JSON and Markdown in the read-only editor.
 * When the backend returns a null signed URL (such as Postgres blob storage), binary previews
 * automatically fall back to an authenticated blob fetch (up to 25 MB).
 */

export type PreviewKind = "image" | "video" | "audio" | "pdf" | "table" | "text" | "none"

const MAX_BLOB_PREVIEW_BYTES = 25 * 1024 * 1024

export function previewKindOf(item: StorageItem): PreviewKind {
  const kind = kindOf(item)
  const ext = item.name.split(".").pop()?.toLowerCase()
  if (kind === "image") return "image"
  if (kind === "video") return "video"
  if (kind === "audio") return "audio"
  if (kind === "pdf") return "pdf"
  if (ext === "csv" || ext === "tsv") return "table"
  if (kind === "code" || kind === "data") return "text"
  return "none"
}

function isBinaryPreview(kind: PreviewKind) {
  return kind === "image" || kind === "video" || kind === "audio" || kind === "pdf"
}

function useBlobFallback(item: StorageItem, kind: PreviewKind, needsFallback: boolean) {
  const [blobUrl, setBlobUrl] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [failed, setFailed] = React.useState(false)

  React.useEffect(() => {
    setBlobUrl(null)
    setFailed(false)
    if (!needsFallback || !isBinaryPreview(kind) || item.size > MAX_BLOB_PREVIEW_BYTES) return

    const controller = new AbortController()
    let activeUrl: string | null = null
    setLoading(true)
    fetchStorageBlob(item.path, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        activeUrl = URL.createObjectURL(blob)
        setBlobUrl(activeUrl)
        setLoading(false)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setFailed(true)
        setLoading(false)
      })

    return () => {
      controller.abort()
      if (activeUrl) URL.revokeObjectURL(activeUrl)
    }
  }, [item.path, item.updatedAt, item.size, kind, needsFallback])

  return { blobUrl, loading, failed }
}

export function FilePreview({ item, size = "panel", className }: { item: StorageItem; size?: "panel" | "large"; className?: string }) {
  const preview = useStoragePreview(item)
  const kind = previewKindOf(item)
  const [directFailed, setDirectFailed] = React.useState(false)
  const [checkerboard, setCheckerboard] = React.useState(false)
  React.useEffect(() => {
    setDirectFailed(false)
    setCheckerboard(false)
  }, [item.path, item.updatedAt])

  const large = size === "large"
  const data = preview.data
  const directUrl = !directFailed && (data?.url || item.thumbnailUrl) ? resolveApiUrl((data?.url ?? item.thumbnailUrl)!) : null
  const needsBlobFallback = isBinaryPreview(kind) && !preview.isPending && (preview.isError || !directUrl)
  const blob = useBlobFallback(item, kind, needsBlobFallback)

  if (kind === "none") return <NoPreview item={item} reason="no-type" className={className} large={large} />
  if (preview.isPending || blob.loading) {
    return <Skeleton className={cn("w-full rounded-xl", large ? "h-[58vh]" : "aspect-[16/10]", className)} />
  }

  const mediaUrl = directUrl ?? blob.blobUrl

  if (isBinaryPreview(kind)) {
    if (!mediaUrl || blob.failed) {
      return <NoPreview item={item} reason={item.size > MAX_BLOB_PREVIEW_BYTES ? "too-large" : "unavailable"} className={className} large={large} />
    }
    switch (kind) {
      case "image":
        return (
          <div className={cn("grid gap-2", className)}>
            <div
              className={cn(
                "relative grid place-items-center overflow-auto rounded-xl border border-border/60",
                checkerboard
                  ? "bg-[repeating-conic-gradient(color-mix(in_oklab,var(--foreground)_9%,transparent)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px]"
                  : "surface-sunken",
                large ? "h-[60vh] p-4" : "aspect-[16/10] p-2"
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- signed or blob preview URLs */}
              <img
                src={mediaUrl}
                alt={`Preview of ${item.name}`}
                onError={() => setDirectFailed(true)}
                className="max-h-full max-w-full rounded object-contain"
              />
            </div>
            {large && (
              <div className="flex items-center justify-end">
                <Button variant="outline" size="xs" onClick={() => setCheckerboard((v) => !v)}>
                  <Icon name="grid" size="xs" />
                  {checkerboard ? "Solid background" : "Transparency grid"}
                </Button>
              </div>
            )}
          </div>
        )
      case "video":
        return (
          <video
            src={mediaUrl}
            controls
            preload="metadata"
            onError={() => setDirectFailed(true)}
            className={cn("w-full rounded-xl border border-border/60 bg-black", large ? "max-h-[62vh]" : "aspect-video", className)}
          >
            <track kind="captions" />
          </video>
        )
      case "audio":
        return (
          <div className={cn("surface-sunken grid gap-3 rounded-xl border border-border/60 p-4", className)}>
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon name="play" size="sm" /> <span className="truncate">{item.name}</span>
            </span>
            <audio src={mediaUrl} controls preload="metadata" onError={() => setDirectFailed(true)} className="w-full" />
          </div>
        )
      case "pdf":
        return (
          <iframe
            src={mediaUrl}
            title={`Preview of ${item.name}`}
            className={cn("w-full rounded-xl border border-border/70 bg-white", large ? "h-[66vh]" : "aspect-[3/4]", className)}
          />
        )
    }
  }

  if (preview.isError || !data || data.text == null) {
    return <NoPreview item={item} reason="unavailable" className={className} large={large} />
  }

  if (kind === "table") {
    const ext = item.name.split(".").pop()?.toLowerCase()
    return <CsvTable text={data.text} delimiter={ext === "tsv" ? "\t" : ","} truncated={data.truncated} large={large} className={className} />
  }

  return <TextPreview item={item} text={data.text} truncated={data.truncated} large={large} className={className} />
}

function TextPreview({
  item,
  text,
  truncated,
  large,
  className,
}: {
  item: StorageItem
  text: string
  truncated: boolean
  large: boolean
  className?: string
}) {
  const isJson = item.name.toLowerCase().endsWith(".json")
  const [pretty, setPretty] = React.useState(false)
  const display = React.useMemo(() => {
    if (!pretty || !isJson) return text
    try {
      return JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      return text
    }
  }, [isJson, pretty, text])

  const copyText = () => {
    void navigator.clipboard
      .writeText(display)
      .then(() => notify.success("Contents copied"))
      .catch(() => notify.error(new Error("Your browser blocked copying.")))
  }

  return (
    <div className={cn("overflow-hidden rounded-xl border border-border/70 bg-background", className)}>
      {large && (
        <div className="surface-band flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5 text-xs">
          <span className="font-mono text-muted-foreground">
            {text.split("\n").length} lines
          </span>
          <div className="flex items-center gap-1.5">
            {isJson && (
              <Button variant="ghost" size="xs" onClick={() => setPretty((p) => !p)}>
                <Icon name="braces" size="xs" />
                {pretty ? "Raw" : "Pretty JSON"}
              </Button>
            )}
            <Button variant="ghost" size="xs" onClick={copyText}>
              <Icon name="copy" size="xs" /> Copy text
            </Button>
          </div>
        </div>
      )}
      <div className={large ? "h-[58dvh]" : "h-40"}>
        <CodeEditor key={item.path} modelPath={`storage/${large ? "expanded" : "panel"}/${item.path}`} filePath={item.name} value={display} onChange={() => {}} readOnly minimal />
      </div>
      {truncated && (
        <p className="border-t border-border/60 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          Showing the start of the file — download it for the rest.
        </p>
      )}
    </div>
  )
}

function NoPreview({
  item,
  reason,
  large,
  className,
}: {
  item: StorageItem
  reason: "no-type" | "unavailable" | "too-large"
  large: boolean
  className?: string
}) {
  const kind = kindOf(item)
  const message =
    reason === "no-type"
      ? "No preview for this file type — download to open it."
      : reason === "too-large"
        ? "File exceeds 25 MB inline preview limit — download to view."
        : "Preview isn't available yet — download to view it."

  return (
    <div className={cn("surface-sunken relative grid place-items-center overflow-hidden rounded-xl border border-border/60 text-center", large ? "h-72" : "aspect-[16/10]", className)}>
      <span aria-hidden className="absolute inset-0 bg-dot-grid opacity-60 mask-fade-edges" />
      <span className="relative grid justify-items-center gap-1.5 px-4">
        <Icon name={kindMeta[kind].icon} size="md" className="text-muted-foreground/80" />
        <span className="font-mono text-2xl font-medium tracking-tight text-foreground/25">{typeLabel(item)}</span>
        <span className="max-w-xs text-xs text-muted-foreground">{message}</span>
      </span>
    </div>
  )
}

/** CSV/TSV as a table: the header row, then up to 150 rows. Handles quoted fields. */
function CsvTable({
  text,
  delimiter = ",",
  truncated,
  large,
  className,
}: {
  text: string
  delimiter?: string
  truncated: boolean
  large: boolean
  className?: string
}) {
  const rows = React.useMemo(() => parseDelimited(text, delimiter).slice(0, 151), [text, delimiter])
  const [head, ...body] = rows
  if (!head) return null
  return (
    <div className={cn("overflow-hidden rounded-xl border border-border/70 bg-background", className)}>
      <div className="overflow-auto" style={{ maxHeight: large ? "62vh" : 220 }}>
        <table className="w-full border-collapse font-mono text-[0.6875rem]">
          <thead className="surface-band sticky top-0 z-10">
            <tr>
              {head.map((cell, i) => (
                <th key={i} className="border-b border-border/60 px-2.5 py-1.5 text-left font-medium whitespace-nowrap text-muted-foreground">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, r) => (
              <tr key={r} className="border-b border-border/40 last:border-0 hover:bg-muted/40">
                {row.map((cell, c) => (
                  <td key={c} className="px-2.5 py-1.5 whitespace-nowrap tabular-nums">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-border/60 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        {body.length} {body.length === 1 ? "row" : "rows"} · {head.length} {head.length === 1 ? "column" : "columns"}
        {truncated || rows.length > 150 ? " shown — download for the full dataset" : ""}
      </p>
    </div>
  )
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === delimiter) {
      row.push(cell)
      cell = ""
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(cell)
      if (row.some((v) => v !== "")) rows.push(row)
      row = []
      cell = ""
    } else cell += c
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

"use client"

import * as React from "react"
import { useQuery } from "@tanstack/react-query"
import { z } from "zod"
import { useFormContext, useWatch } from "react-hook-form"

import { cn } from "@/lib/utils"
import { ApiError, apiFetch } from "@/lib/api-client"
import { Icon } from "@/components/shared/icon"
import { settingInputClass } from "@/components/shared/settings-table"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import type { NewDeploymentValues } from "@/features/deploy/components/schema"

const directoryItemSchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.enum(["file", "directory"]),
  size: z.number().default(0),
})

type DirectoryItem = z.infer<typeof directoryItemSchema>

function directoryQuery(repositoryId: string, branch: string, path: string) {
  const params = new URLSearchParams({ branch, path })
  return {
    queryKey: ["git", "directory", repositoryId, branch, path] as const,
    queryFn: () =>
      apiFetch(`/v1/git/repositories/${encodeURIComponent(repositoryId)}/directory?${params.toString()}`, {
        schema: z.array(directoryItemSchema),
      }),
    staleTime: 30_000,
  }
}

export function RootDirectoryPicker({ repositoryId, branch }: { repositoryId: string; branch: string }) {
  const { control, setValue } = useFormContext<NewDeploymentValues>()
  const selectedPath = useWatch({ control, name: "rootDirectory" }) || ""
  const [open, setOpen] = React.useState(false)
  const [path, setPath] = React.useState("")

  const query = useQuery({
    ...directoryQuery(repositoryId, branch, path),
    enabled: open && Boolean(repositoryId && branch),
  })

  React.useEffect(() => {
    setPath("")
    setOpen(false)
  }, [repositoryId, branch])

  const openDialog = () => {
    setPath(selectedPath)
    setOpen(true)
  }

  const selectPath = (nextPath: string) => {
    setValue("rootDirectory", nextPath, { shouldDirty: true, shouldValidate: true })
    setOpen(false)
  }

  const segments = path ? path.split("/").filter(Boolean) : []
  const parent = segments.length > 1 ? segments.slice(0, -1).join("/") : ""
  const directories = query.data?.filter((item: DirectoryItem) => item.type === "directory") ?? []
  const errorMessage =
    query.error instanceof ApiError && typeof (query.error.body as { message?: unknown })?.message === "string"
      ? (query.error.body as { message: string }).message
      : null

  return (
    <>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={openDialog}
          className={cn(settingInputClass, "flex flex-1 items-center gap-2 text-left")}
        >
          <Icon name="folder" size="xs" className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{selectedPath || "/"}</span>
          {selectedPath === "" && <span className="ml-auto shrink-0 font-sans text-xs text-muted-foreground">Repository root</span>}
        </button>

        <Button type="button" size="xs" variant="outline" onClick={openDialog}>
          <Icon name="folder" size="xs" />
          Browse
        </Button>

        {selectedPath !== "" && (
          <Button type="button" size="xs" variant="ghost" onClick={() => selectPath("")}>
            Use root
          </Button>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-lg">
          <div className="grid gap-1 border-b border-border/60 px-5 py-4 pr-12">
            <DialogTitle className="text-base">Root directory</DialogTitle>
            <DialogDescription>Choose the folder where your application lives. Files are hidden.</DialogDescription>
          </div>

          {/* Clickable path breadcrumb */}
          <div className="flex items-center gap-2 border-b border-border/60 bg-card/60 px-5 py-2.5">
            <nav aria-label="Current path" className="flex min-w-0 flex-1 flex-wrap items-center gap-1 font-mono text-xs">
              <button
                type="button"
                onClick={() => setPath("")}
                className={cn(
                  "rounded px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.06]",
                  path === "" ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
                )}
              >
                /
              </button>
              {segments.map((segment, index) => {
                const target = segments.slice(0, index + 1).join("/")
                const isLast = index === segments.length - 1
                return (
                  <React.Fragment key={target}>
                    <span aria-hidden className="text-muted-foreground/50">/</span>
                    <button
                      type="button"
                      onClick={() => setPath(target)}
                      className={cn(
                        "max-w-40 truncate rounded px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.06]",
                        isLast ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {segment}
                    </button>
                  </React.Fragment>
                )
              })}
            </nav>

            {path && (
              <Button type="button" size="xs" variant="ghost" onClick={() => setPath(parent)}>
                <Icon name="arrow-up" size="xs" />
                Up
              </Button>
            )}
          </div>

          {/* Directory list */}
          <div className="p-4">
            <div className="surface-raised max-h-72 overflow-y-auto rounded-xl">
              {query.isPending ? (
                <div className="divide-y divide-border/50">
                  {Array.from({ length: 4 }, (_, i) => (
                    <div key={i} className="flex items-center gap-2.5 px-3.5 py-2.5">
                      <Skeleton className="size-4 shrink-0 rounded" />
                      <Skeleton className="h-3.5 w-32" />
                    </div>
                  ))}
                </div>
              ) : query.isError ? (
                <div className="grid justify-items-center gap-2 px-4 py-8 text-center">
                  <p className="max-w-full text-xs text-destructive">{errorMessage ?? "Couldn't load this directory."}</p>
                  <Button type="button" size="xs" variant="outline" onClick={() => query.refetch()}>
                    Try again
                  </Button>
                </div>
              ) : directories.length > 0 ? (
                directories.map((item: DirectoryItem) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => setPath(item.path)}
                    className="group flex w-full items-center gap-2.5 border-b border-border/50 px-3.5 py-2.5 text-left text-xs transition-colors outline-none last:border-b-0 hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
                  >
                    <Icon name="folder" size="xs" className="shrink-0 text-muted-foreground group-hover:text-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono">{item.name}</span>
                    <Icon name="chevron-right" size="xs" className="shrink-0 text-muted-foreground transition-transform duration-300 ease-out-expo group-hover:translate-x-0.5" />
                  </button>
                ))
              ) : (
                <p className="px-4 py-8 text-center text-xs text-muted-foreground">No subdirectories here — you can select this folder.</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-card/60 px-5 py-3.5">
            <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{path ? `/${path}` : "Repository root"}</span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" onClick={() => selectPath(path)}>
                {path ? `Use /${path}` : "Use repository root"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

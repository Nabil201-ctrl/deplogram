"use client"

import * as React from "react"
import { useQuery } from "@tanstack/react-query"
import { z } from "zod"
import { useFormContext, useWatch } from "react-hook-form"

import { apiFetch } from "@/lib/api-client"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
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
    queryFn: () => apiFetch(
      `/v1/git/repositories/${encodeURIComponent(repositoryId)}/directory?${params.toString()}`,
      { schema: z.array(directoryItemSchema) },
    ),
    staleTime: 30_000,
  }
}

export function RootDirectoryPicker({ repositoryId, branch }: { repositoryId: string; branch: string }) {
  const { control, setValue } = useFormContext<NewDeploymentValues>()
  const selectedPath = useWatch({ control, name: "rootDirectory" }) || ""
  const [open, setOpen] = React.useState(false)
  const [path, setPath] = React.useState("")
  const query = useQuery({ ...directoryQuery(repositoryId, branch, path), enabled: open && Boolean(repositoryId && branch) })

  React.useEffect(() => {
    setPath("")
    setOpen(false)
  }, [repositoryId, branch])

  const selectPath = (nextPath: string) => {
    setValue("rootDirectory", nextPath, { shouldDirty: true, shouldValidate: true })
    setPath(nextPath)
    setOpen(false)
  }

  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="surface-raised flex min-w-0 flex-1 items-center gap-2 rounded-lg px-3 py-2">
          <Icon name="folder" size="sm" className="shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-xs">{selectedPath || "/"}</span>
          {selectedPath === "" && <span className="ml-auto text-[0.6875rem] text-muted-foreground">Repository root</span>}
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => { setPath(""); setOpen((value) => !value) }}>
          <Icon name="folder-search" size="xs" />
          Browse
        </Button>
        {selectedPath !== "" && (
          <Button type="button" size="sm" variant="ghost" onClick={() => selectPath("")}>Use root</Button>
        )}
      </div>

      {open && (
        <div className="rounded-xl border border-border/70 bg-card p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium">Choose application directory</p>
              <p className="truncate font-mono text-[0.6875rem] text-muted-foreground">/{path}</p>
            </div>
            {path && <Button type="button" size="xs" variant="ghost" onClick={() => setPath(parent)}> <Icon name="arrow-up" size="xs" /> Up</Button>}
            <Button type="button" size="xs" onClick={() => selectPath(path)}>Use this directory</Button>
          </div>
          <div className="max-h-56 overflow-y-auto rounded-lg border border-border/60">
            {query.isPending ? (
              <p className="p-3 text-xs text-muted-foreground">Loading repository contents…</p>
            ) : query.isError ? (
              <div className="p-3">
                <p className="text-xs text-destructive">Couldn't load this directory.</p>
                <Button type="button" size="xs" variant="ghost" onClick={() => query.refetch()}>Try again</Button>
              </div>
            ) : query.data?.filter((item: DirectoryItem) => item.type === "directory").length ? (
              query.data.filter((item: DirectoryItem) => item.type === "directory").map((item: DirectoryItem) => (
                <button key={item.path} type="button" onClick={() => setPath(item.path)} className="flex w-full items-center gap-2 border-b border-border/40 px-3 py-2 text-left text-xs last:border-0 hover:bg-muted/50">
                  <Icon name="folder" size="xs" className="text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-mono">{item.name}</span>
                  <Icon name="chevron-right" size="xs" className="text-muted-foreground" />
                </button>
              ))
            ) : (
              <p className="p-3 text-xs text-muted-foreground">No subdirectories here. You can use this directory.</p>
            )}
          </div>
          <p className="mt-2 text-[0.6875rem] text-muted-foreground">Files are hidden. Select a folder to navigate, then choose it as the project root.</p>
        </div>
      )}
    </div>
  )
}

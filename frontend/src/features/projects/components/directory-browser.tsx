"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import { useDirectory, useSetRootDirectory } from "@/features/projects/projects"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ScrollArea } from "@/components/ui/scroll-area"

interface DirectoryBrowserProps {
  repositoryId: string | null
  repositoryName: string
  branch: string
  initialPath: string
  onSelect: (path: string) => void
}

interface DirectoryEntry {
  id: string
  type: "file" | "directory"
  path: string
  size: number
}

export function DirectoryBrowser({
  repositoryId,
  repositoryName,
  branch,
  initialPath = "",
  onSelect,
}: DirectoryBrowserProps) {
  const [currentPath, setCurrentPath] = useState<string>(initialPath)
  const [selectedPath, setSelectedPath] = useState<string>(initialPath)
  const [breadcrumbs, setBreadcrumbs] = useState<string[]>([])

  const { data: entries, isLoading } = useDirectory(repositoryId ?? "", currentPath, branch)
  const { setRootDirectory: setRootDirFn, pending: isSettingRootDir } = useSetRootDirectory(
    repositoryId ?? ""
  )

  // Update breadcrumbs when path changes
  useEffect(() => {
    const parts = currentPath.split("/").filter(Boolean)
    setBreadcrumbs(parts)
  }, [currentPath])

  // Reset current path when repository changes
  useEffect(() => {
    setCurrentPath(initialPath)
    setSelectedPath(initialPath)
  }, [repositoryId, branch, initialPath])

  const isDirectorySelected = selectedPath === currentPath

  const goIntoDirectory = (path: string) => {
    setCurrentPath(path)
  }

  const goUp = () => {
    const parts = currentPath.split("/").filter(Boolean)
    parts.pop()
    setCurrentPath(parts.join("/"))
  }

  const toggleSelect = (path: string) => {
    setSelectedPath(selectedPath === path ? "" : path)
  }

  const selectAsRoot = async () => {
    const pathToSet = selectedPath || currentPath || ""
    await setRootDirFn(pathToDirPath(pathToSet))
    setSelectedPath(pathToSet)
  }

  const pathToDirPath = (path: string) => path || "/"

  const breadcrumbClick = (index: number) => {
    const parts = currentPath.split("/").filter(Boolean)
    setCurrentPath(parts.slice(0, index + 1).join("/"))
  }

  if (!repositoryId) {
    return null
  }

  return (
    <div className="flex flex-col h-full gap-3 border rounded-lg border-border p-4 bg-surface">
      <Separator orientation="horizontal" className="my-2" />
      <div className="flex flex-col gap-2">
        {/* Breadcrumbs */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-1">
            <Button variant="ghost" size="sm" onClick={() => setCurrentPath("")}>
              <Icon name="home" size="xs" />
              Root
            </Button>
            {breadcrumbs.map((part, index) => (
              <Button
                key={part}
                variant={index === breadcrumbs.length - 1 ? "secondary" : "ghost"}
                size="sm"
                onClick={() => breadcrumbClick(index)}
              >
                {part}
              </Button>
            ))}
          </div>

          {/* Directory listing */}
          <ScrollArea className="h-[200px] rounded-sm border border-border bg-surface">
            <div className="flex flex-col gap-1">
              {/* Go up button */}
              {currentPath && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="flex items-center gap-2 text-left"
                  onClick={goUp}
                >
                  <Icon name="chevron-right" size="xs" />
                  <span className="text-muted-foreground text-sm">..</span>
                </Button>
              )}

              {entries?.map((entry) => (
                <Button
                  key={entry.path}
                  variant={
                    entry.type === "directory"
                      ? "secondary"
                      : selectedPath === entry.path
                      ? "destructive"
                      : "ghost"
                  }
                  size="sm"
                  className="flex items-center gap-2 text-left"
                  onClick={() => {
                    if (entry.type === "directory") {
                      goIntoDirectory(entry.path)
                    } else {
                      toggleSelect(entry.path)
                    }
                  }}
                >
                <div className="flex items-center gap-2 flex-1">
                  <Icon
                    name={entry.type === "directory" ? "folder" : "file"}
                    size="xs"
                    className={
                      entry.type === "directory"
                        ? "text-muted-foreground"
                        : selectedPath === entry.path
                        ? "text-destructive"
                        : "text-muted-foreground"
                      }
                    />
                    <span className="flex-1 truncate">{entry.path.split("/").pop()}</span>
                    {entry.type === "file" && (
                      <span className="ml-auto text-xs text-muted-foreground">
                        {formatBytes(entry.size)}
                      </span>
                    )}
                  </div>
                  {entry.type === "file" && selectedPath === entry.path && (
                    <Icon name="check" size="xs" className="text-destructive" />
                  )}
                </Button>
              ))}
              {entries?.length === 0 && !isLoading && (
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                  Empty directory
                </div>
              )}
            </div>
          </ScrollArea>

          {/* Action buttons */}
          <div className="flex flex-col gap-2 pt-2 border-t border-border">
            {isDirectorySelected ? (
              <Button
                variant="destructive"
                size="sm"
                disabled={isSettingRootDir}
                onClick={selectAsRoot}
                className="w-full"
              >
                {isSettingRootDir ? "Selecting..." : "Set as root directory"}
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled={isSettingRootDir} onClick={() => toggleSelect(currentPath)}>
                Select current directory
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B"
  const k = 1024
  const sizes = ["B", "KB", "MB", "GB"]
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i]
}

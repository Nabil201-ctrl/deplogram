"use client"

import * as React from "react"
import Link from "next/link"

import { utilityList } from "@/features/utilities/utilities"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import { ToolGlyph } from "./tool-glyph"

export function UtilitiesIndex() {
  const [query, setQuery] = React.useState("")
  const tools = utilityList.filter((tool) =>
    `${tool.title} ${tool.description}`.toLowerCase().includes(query.trim().toLowerCase())
  )

  return (
    <div className="@container grid min-w-0 gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="surface-sunken flex h-9 w-full max-w-sm items-center gap-2 rounded-full border border-input px-3.5 text-muted-foreground focus-within:ring-2 focus-within:ring-ring/50">
          <Icon name="search" size="xs" />
          <input
            type="text"
            aria-label="Search utilities"
            placeholder="Search utilities"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") setQuery("") }}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {query && <button type="button" aria-label="Clear search" onClick={() => setQuery("")}><Icon name="x" size="xs" /></button>}
        </div>
        <span role="status" className="text-xs text-muted-foreground">
          {tools.length} {tools.length === 1 ? "utility" : "utilities"}
        </span>
      </div>

      {tools.length ? (
        <ul className="grid gap-4 @min-[530px]:grid-cols-2 @min-[840px]:grid-cols-3">
          {tools.map((tool) => (
            <li key={tool.id}>
              <Link
                href={`/dashboard/utilities/${tool.id}`}
                className="group flex h-full flex-col overflow-hidden rounded-2xl border border-border/75 bg-card shadow-sm transition-colors outline-none hover:border-brand/45 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="workspace-grid surface-band flex h-28 items-center justify-center gap-4 border-b border-border/70">
                  <span aria-hidden className="h-1 w-14 bg-[repeating-linear-gradient(90deg,currentColor_0_4px,transparent_4px_7px)] text-foreground/15 [mask-image:linear-gradient(90deg,transparent,black)] motion-safe:animate-[cable-flow_4s_linear_infinite]" />
                  <ToolGlyph id={tool.id} />
                  <span aria-hidden className="h-1 w-14 bg-[repeating-linear-gradient(90deg,currentColor_0_4px,transparent_4px_7px)] text-foreground/15 [mask-image:linear-gradient(90deg,black,transparent)] motion-safe:animate-[cable-flow_4s_linear_infinite]" />
                </span>
                <span className="flex grow flex-col gap-1.5 p-5">
                  <span className="flex items-center justify-between text-lg font-semibold tracking-tight">
                    {tool.title}
                    <Icon name="arrow-up-right" size="sm" className="text-muted-foreground transition-colors group-hover:text-brand-ink" />
                  </span>
                  <span className="mb-3 text-sm text-pretty text-muted-foreground">{tool.description}</span>
                  <span className="mt-auto flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Icon name={tool.local ? "shield" : "network"} size="xs" />
                    {tool.local ? "Runs in your browser" : "Workspace endpoint"}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="workspace-grid grid justify-items-center gap-4 rounded-2xl border border-dashed bg-card py-14 text-sm">
          No utilities match your search.
          <Button variant="secondary" size="sm" onClick={() => setQuery("")}>Show all utilities</Button>
        </div>
      )}
    </div>
  )
}

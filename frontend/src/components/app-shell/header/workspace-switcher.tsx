"use client"

import Link from "next/link"

import { planLabel, useCurrentWorkspace, workspaceDisplayName } from "@/features/workspace/workspace"
import { useViewer } from "@/features/auth/session"
import { Icon } from "@/components/shared/icon"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { CrumbTrigger } from "@/components/app-shell/header/crumb"

function PlanBadge({ plan }: { plan: string }) {
  return <span className="rounded-md border bg-muted/50 px-1.5 py-0.5 text-[0.6875rem] leading-tight text-muted-foreground">{plan}</span>
}

/** First breadcrumb segment: the workspace and its plan. Teams come after the MVP. */
export function WorkspaceSwitcher() {
  const { data: workspace, isPending } = useCurrentWorkspace()
  const { data: viewer } = useViewer()
  const name = workspaceDisplayName(workspace, viewer)

  return (
    <li className="min-w-0">
      <DropdownMenu>
        <CrumbTrigger label={`Workspace: ${name}`}>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-brand/10 font-mono text-xs font-semibold text-brand-ink">
            {name.replace(/^your\s+/i, "").charAt(0).toUpperCase()}
          </span>
          {isPending ? (
            <Skeleton className="h-4 w-20" />
          ) : (
            <>
              <span className="hidden truncate lg:inline">{name}</span>
              {workspace && <span className="hidden shrink-0 xl:inline"><PlanBadge plan={planLabel[workspace.plan]} /></span>}
            </>
          )}
        </CrumbTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="text-xs text-muted-foreground">Workspace</DropdownMenuLabel>
            <DropdownMenuItem render={<Link href="/dashboard" />}>
              <span className="truncate">{name}</span>
              {workspace && <PlanBadge plan={planLabel[workspace.plan]} />}
              <Icon name="check" size="xs" className="ml-auto" />
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem render={<Link href="/dashboard/usage" />}>
            <Icon name="gauge" />
            Usage & limits
          </DropdownMenuItem>
          <DropdownMenuItem render={<Link href="/dashboard/settings" />}>
            <Icon name="settings" />
            Settings
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled>
            <Icon name="users" />
            Create a team
            <span className="ml-auto text-xs text-muted-foreground">Soon</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}

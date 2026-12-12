"use client"

import Link from "next/link"

import { useConnectGitHub, useDisconnectGitHub, useSyncRepositories } from "@/features/account/git"
import { useGitConnection } from "@/features/deploy/deploy"
import { useProjects } from "@/features/projects/projects"
import { notify, useConfirm } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { SettingRow, SettingsTable } from "@/components/shared/settings-table"
import { StatusDot } from "@/components/shared/status-dot"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/app-shell/error-state"
import { PageSection } from "@/components/app-shell/page"

/** Settings › Git connections and repository access. */
export function GitSettings({ result }: { result?: "connected" | "error" }) {
  const connection = useGitConnection()
  const connected = connection.data?.connected ?? false

  return (
    <>
      <PageSection title="GitHub" description="Connect the GitHub account that Deplogram uses to import repositories.">
        {result === "error" && <p role="alert" className="text-sm text-destructive">GitHub could not be connected. Try again.</p>}
        {result === "connected" && <p role="status" className="text-sm text-muted-foreground">GitHub connected. Your repositories are ready to import.</p>}
        {connection.isPending ? (
          <Skeleton className="h-14 rounded-xl" />
        ) : connection.isError ? (
          <ErrorState size="compact" title="Couldn't check your GitHub connection." onRetry={() => connection.refetch()} />
        ) : (
          <AccountRow connected={connected} account={connection.data.account} />
        )}
      </PageSection>
      {connected && <RepositoryAccess />}
      {connected && <LinkedProjects />}
      <PageSection title="Other providers">
        <div className="rounded-2xl border border-border/70 bg-card p-1.5">
          <ul className="surface-raised divide-y divide-border/50 overflow-hidden rounded-xl">
            {["GitLab", "Bitbucket"].map((name) => (
              <li key={name} className="flex items-center gap-3 px-4 py-3 text-sm text-muted-foreground">
                <Icon name="git-branch" size="sm" />
                {name}
                <span className="ml-auto rounded-full border border-border px-2 py-px text-[0.6875rem]">Soon</span>
              </li>
            ))}
          </ul>
        </div>
      </PageSection>
    </>
  )
}

function AccountRow({ connected, account }: { connected: boolean; account: string | null }) {
  const connect = useConnectGitHub()
  const disconnect = useDisconnectGitHub()
  const confirm = useConfirm()
  return (
    <SettingsTable>
      <SettingRow
        label="Account"
        aside={
          connected ? (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              onClick={() =>
                void confirm({
                  title: "Disconnect GitHub?",
                  description: "Your projects keep running, but pushes stop deploying and you can't start new projects from GitHub until you reconnect.",
                  confirmLabel: "Disconnect",
                  tone: "destructive",
                  action: async () => {
                    await disconnect.mutateAsync()
                    notify.success("GitHub disconnected")
                  },
                })
              }
            >
              Disconnect
            </Button>
          ) : (
            <Button
              size="sm"
              className="ml-auto"
              loading={connect.isPending}
              onClick={() =>
                connect.mutate(undefined, {
                  onError: (error) => notify.error(error, { title: "Couldn't reach GitHub" }),
                })
              }
            >
              <Icon name="github" /> Connect GitHub
            </Button>
          )
        }
      >
        <span className="flex min-w-0 items-center gap-2 px-2 text-sm">
          <Icon name="github" size="sm" />
          {connected ? (
            <>
              <span className="truncate font-mono">@{account}</span>
              <StatusDot tone="success" size="sm" />
              <span className="text-xs text-muted-foreground">Connected</span>
            </>
          ) : (
            <span className="text-muted-foreground">Not connected</span>
          )}
        </span>
      </SettingRow>
    </SettingsTable>
  )
}

function RepositoryAccess() {
  const sync = useSyncRepositories()
  return (
    <PageSection title="Repository access" description="Refresh Deplogram after changing repository access on GitHub."
    >
        <Button size="sm" variant="outline" loading={sync.isPending} onClick={() => sync.mutate(undefined, {
          onSuccess: () => notify.success("Repositories refreshed"),
          onError: (error) => notify.error(error, { title: "Couldn't refresh GitHub repositories" }),
        })}>
          <Icon name="refresh" /> Refresh repositories
        </Button>
    </PageSection>
  )
}

function LinkedProjects() {
  const { data, isPending } = useProjects()
  if (isPending) return <Skeleton className="h-32 rounded-xl" />
  if (!data?.length) return null
  return (
    <PageSection title="Deploying from GitHub" description={`${data.length} ${data.length === 1 ? "project" : "projects"} can redeploy through a configured repository webhook.`}>
      <div className="rounded-2xl border border-border/70 bg-card p-1.5">
        <ul className="surface-raised divide-y divide-border/50 overflow-hidden rounded-xl">
          {data.map((project) => (
            <li key={project.id}>
              <Link href={`/dashboard/projects/${project.id}/settings`} className="flex items-center gap-3 px-4 py-2.5 text-sm outline-none hover:bg-muted/40 focus-visible:bg-muted/40">
                <span className="w-40 shrink-0 truncate font-medium">{project.name}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[0.8125rem] text-muted-foreground">
                  {project.repository}
                  <span className="text-muted-foreground/60"> @ </span>
                  {project.branch}
                </span>
                <Icon name="chevron-right" size="xs" className="text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </PageSection>
  )
}

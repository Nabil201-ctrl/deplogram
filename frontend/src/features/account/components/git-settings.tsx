"use client"

import Link from "next/link"

import { GITHUB_APP_INSTALL_URL, useConnectGitHub, useDisconnectGitHub, useSyncRepositories } from "@/features/account/git"
import { useGitConnection } from "@/features/deploy/deploy"
import { useProjects } from "@/features/projects/projects"
import { Callout, notify, useConfirm } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { SettingRow, SettingsTable } from "@/components/shared/settings-table"
import { StatusDot } from "@/components/shared/status-dot"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/app-shell/error-state"
import { PageSection } from "@/components/app-shell/page"

/** Settings › Git connections and repository access. */
export function GitSettings({ result }: { result?: "connected" | "error" }) {
  const connection = useGitConnection()
  const connected = connection.data?.connected ?? false

  return (
    <div className="grid gap-6">
      {result === "error" && (
        <Callout tone="danger" title="GitHub could not be connected">
          GitHub declined or cancelled the authorisation request. Try connecting again below.
        </Callout>
      )}
      {result === "connected" && (
        <Callout tone="success" dismissId="git:connected" title="GitHub connected">
          Your repositories are ready to import and deploy automatically on push.
        </Callout>
      )}
      <PageSection title="GitHub" description="Connect the GitHub account that Deplogram uses to import repositories.">
        {connection.isPending ? (
          <Skeleton className="h-14 rounded-2xl" />
        ) : connection.isError ? (
          <ErrorState size="compact" title="Couldn't check your GitHub connection." onRetry={() => connection.refetch()} />
        ) : (
          <div className="workspace-grid rounded-2xl border border-border/70 bg-card p-3 shadow-sm">
            <AccountRow connected={connected} account={connection.data.account} />
          </div>
        )}
      </PageSection>
      {connected && <RepositoryAccess />}
      {connected && <LinkedProjects />}

    </div>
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
        <span className="flex min-w-0 flex-wrap items-center gap-2 px-2 text-sm">
          <Icon name="github" size="sm" />
          {connected ? (
            <>
              {account && <span className="truncate font-medium">@{account}</span>}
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
    <PageSection title="Repository access" description="Refresh the repository list after changing access on GitHub.">
      <div className="rounded-2xl border border-border/70 bg-card p-1.5">
        <div className="surface-raised flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
          <p className="text-xs text-muted-foreground">Manage which repositories Deplogram can access.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={sync.isPending}
              onClick={() =>
                sync.mutate(undefined, {
                  onSuccess: ({ repositories }) =>
                    notify.success(`Synced ${repositories.length} ${repositories.length === 1 ? "repository" : "repositories"}`),
                  onError: (error) => notify.error(error, { title: "Couldn't refresh GitHub repositories" }),
                })
              }
            >
              <Icon name="refresh" /> Refresh repositories
            </Button>
            <a href={GITHUB_APP_INSTALL_URL} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Manage on GitHub <Icon name="arrow-up-right" size="xs" />
            </a>
          </div>
        </div>
      </div>
    </PageSection>
  )
}

function LinkedProjects() {
  const { data, isPending, error, refetch } = useProjects()
  const linked = data?.filter((project) => project.repository)
  if (isPending) return <Skeleton className="h-32 rounded-xl" />
  if (error && !data) return <ErrorState size="compact" title="Linked projects didn’t load." onRetry={() => refetch()} />
  if (!linked?.length) return null
  return (
    <PageSection title="Deploying from GitHub" description={`${linked.length} linked ${linked.length === 1 ? "project" : "projects"}. Open a project to review its deployment settings.`}>
      <div className="rounded-2xl border border-border/70 bg-card p-1.5">
        <ul className="surface-raised divide-y divide-border/50 overflow-hidden rounded-xl">
          {linked.map((project) => (
            <li key={project.id}>
              <Link href={`/dashboard/projects/${project.id}/settings`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-sm outline-none sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] hover:bg-muted/40 focus-visible:bg-muted/40">
                <span className="truncate font-medium">{project.name}</span>
                <span className="col-start-1 row-start-2 min-w-0 truncate text-[0.8125rem] sm:col-auto sm:row-auto text-muted-foreground">
                  {project.repository}
                  <span className="text-muted-foreground/60"> · </span>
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

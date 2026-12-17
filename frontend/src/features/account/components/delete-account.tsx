"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"

import { useDeleteAccount } from "@/features/account/account"
import { useViewer } from "@/features/auth/session"
import { useProjects } from "@/features/projects/projects"
import { Callout, notify, useConfirm } from "@/components/feedback"
import { PageSection } from "@/components/app-shell/page"
import { Icon, type IconName } from "@/components/shared/icon"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

/** Settings › Delete account: clear scope impact, safer alternatives, and email-confirmed deletion. */
export function DeleteAccount() {
  const router = useRouter()
  const confirm = useConfirm()
  const { data: viewer, isPending } = useViewer()
  const { data: projects } = useProjects()
  const deleteAccount = useDeleteAccount()

  const projectCount = projects?.length ?? 0

  const consequences: { icon: IconName; title: string; detail: string }[] = [
    {
      icon: "rocket",
      title: projectCount > 0 ? `${projectCount} ${projectCount === 1 ? "project" : "projects"} & deployments` : "Projects & deployments",
      detail: "Every live app goes offline immediately and its build logs and environment variables are erased.",
    },
    {
      icon: "database",
      title: "Storage, CodePad & migrations",
      detail: "All uploaded objects, CodePad workspaces, SSH keys, and migration records are permanently deleted.",
    },
    {
      icon: "key-round",
      title: "API keys & integrations",
      detail: "All active API keys stop authenticating immediately and GitHub webhooks are revoked.",
    },
    {
      icon: "user",
      title: "Identity & active sessions",
      detail: "Your account is permanently closed. You can register again later, but no data can be recovered.",
    },
  ]

  const start = async () => {
    if (!viewer) return
    const confirmed = await confirm({
      tone: "destructive",
      title: "Delete your account?",
      description: `This can't be undone. ${projectCount === 1 ? "Your project goes" : `All ${projectCount} of your projects go`} offline immediately and everything in your workspace is deleted.`,
      confirmText: viewer.email,
      confirmLabel: "Delete account",
      action: () => deleteAccount.mutateAsync(),
    })
    if (confirmed) {
      notify.success("Your account has been deleted", { description: "Thanks for trying Deplogram." })
      router.replace("/")
    }
  }

  return (
    <div className="grid gap-6">
      <Callout tone="danger" title="Account deletion is immediate and irreversible">
        Once confirmed, every resource tied to your workspace is permanently destroyed and cannot be restored.
      </Callout>

      <PageSection title="What gets removed">
        <div className="rounded-2xl border border-border/70 bg-card p-1.5">
          <ul className="surface-raised divide-y divide-border/50 overflow-hidden rounded-xl">
            {consequences.map((item) => (
              <li key={item.title} className="flex items-start gap-3 px-4 py-3">
                <span className="surface-band flex size-8 shrink-0 items-center justify-center rounded-lg text-destructive">
                  <Icon name={item.icon} size="xs" />
                </span>
                <div className="grid min-w-0 gap-0.5">
                  <span className="text-sm font-medium text-foreground">{item.title}</span>
                  <span className="text-xs text-pretty text-muted-foreground">{item.detail}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </PageSection>

      <Callout
        tone="info"
        icon="shield"
        title="Only cleaning up projects or keys?"
        actions={
          <>
            <Link href="/dashboard/projects" className={buttonVariants({ variant: "outline", size: "xs" })}>
              Manage projects
            </Link>
            <Link href="/dashboard/apis/keys" className={buttonVariants({ variant: "ghost", size: "xs" })}>
              Revoke API keys
            </Link>
          </>
        }
      >
        You can delete individual projects, revoke API keys, or disconnect GitHub without closing your account.
      </Callout>

      <PageSection title="Danger zone">
        <div className="surface-raised flex flex-wrap items-center justify-between gap-4 rounded-2xl border-destructive/30 px-4 py-4 sm:px-5">
          <div className="grid gap-1">
            <p className="text-sm font-medium">Permanently delete this account</p>
            {isPending ? (
              <Skeleton className="h-4 w-48" />
            ) : (
              <p className="text-xs text-muted-foreground">
                Signed in as <span className="font-mono text-foreground">{viewer?.email}</span>
              </p>
            )}
          </div>
          <Button variant="destructive" disabled={!viewer} onClick={start}>
            Delete account…
          </Button>
        </div>
      </PageSection>
    </div>
  )
}

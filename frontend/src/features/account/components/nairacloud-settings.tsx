"use client"

import * as React from "react"

import { notify, useConfirm } from "@/components/feedback"
import { PageSection } from "@/components/app-shell/page"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/app-shell/error-state"
import { useConnectNairaCloud, useDisconnectNairaCloud, useNairaCloudConnection } from "@/features/account/nairacloud"

export function NairaCloudSettings() {
  const connection = useNairaCloudConnection()
  const connect = useConnectNairaCloud()
  const disconnect = useDisconnectNairaCloud()
  const confirm = useConfirm()
  const [apiKey, setApiKey] = React.useState("")

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    try {
      await connect.mutateAsync(apiKey.trim())
      setApiKey("")
      notify.success("NairaCloud account connected")
    } catch (error) {
      notify.error(error, { title: "Couldn't connect NairaCloud" })
    }
  }

  return (
    <PageSection
      title="NairaCloud compute"
      description="Link your own NairaCloud account to use its compute resources. Instances and compute charges remain under your NairaCloud account."
    >
      {connection.isPending ? (
        <Skeleton className="h-20 rounded-xl" />
      ) : connection.isError ? (
        <ErrorState size="compact" title="Couldn't check your NairaCloud connection." onRetry={() => connection.refetch()} />
      ) : connection.data.connected ? (
        <div className="surface-raised flex flex-wrap items-center gap-3 rounded-xl border border-border/60 p-4">
          <span className="grid size-9 place-items-center rounded-lg bg-success/10 text-success">
            <Icon name="cloud" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">NairaCloud account linked</p>
            <p className="font-mono text-xs text-muted-foreground">{connection.data.keyHint}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            loading={disconnect.isPending}
            onClick={() => void confirm({
              title: "Disconnect NairaCloud?",
              description: "Deplogram will no longer be able to access this NairaCloud account. Existing NairaCloud instances will not be deleted.",
              confirmLabel: "Disconnect",
              tone: "destructive",
              action: async () => {
                await disconnect.mutateAsync()
                notify.success("NairaCloud disconnected")
              },
            })}
          >
            Disconnect
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="surface-raised grid gap-3 rounded-xl border border-border/60 p-4">
          <div className="flex items-start gap-2 text-sm text-muted-foreground">
            <Icon name="shield-check" size="sm" className="mt-0.5 shrink-0" />
            <p>Create a live API key in your NairaCloud dashboard and paste it here. Deplogram verifies it and encrypts it at rest. The key is never displayed again.</p>
          </div>
          <label htmlFor="nairacloud-api-key" className="text-sm font-medium">NairaCloud live API key</label>
          <input
            id="nairacloud-api-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="nc_live_…"
            className="h-10 w-full rounded-lg border border-border bg-background px-3 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            required
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="sm" loading={connect.isPending} disabled={!apiKey.trim()}>
              Connect account
            </Button>
            <a href="https://www.nairacloud.xyz/dashboard/api-keys" target="_blank" rel="noreferrer" className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">
              Create an API key <Icon name="external-link" size="xs" />
            </a>
          </div>
        </form>
      )}
    </PageSection>
  )
}

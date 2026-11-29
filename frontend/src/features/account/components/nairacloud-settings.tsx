"use client"

import * as React from "react"

import { notify, useConfirm } from "@/components/feedback"
import { PageSection } from "@/components/app-shell/page"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/app-shell/error-state"
import {
  useConnectNairaCloud,
  useCreateNairaCloudCheckout,
  useCreateNairaCloudInstance,
  useDisconnectNairaCloud,
  useNairaCloudConnection,
  useNairaCloudInstances,
  useNairaCloudPlans,
  useNairaCloudSshKeys,
} from "@/features/account/nairacloud"

const images = ["ubuntu-24.04", "ubuntu-22.04", "debian-12", "almalinux-9"]

function naira(value: number | null | undefined) {
  if (value == null) return "Price unavailable"
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  }).format(value)
}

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

  const connected = connection.data?.connected === true

  return (
    <>
      <PageSection
        title="NairaCloud compute"
        description="Link your own NairaCloud account to use its compute resources. Instances and compute charges remain under your NairaCloud account."
      >
        {connection.isPending ? (
          <Skeleton className="h-20 rounded-xl" />
        ) : connection.isError ? (
          <ErrorState size="compact" title="Couldn't check your NairaCloud connection." onRetry={() => connection.refetch()} />
        ) : connected ? (
          <div className="surface-raised flex flex-wrap items-center gap-3 rounded-xl border border-border/60 p-4">
            <span className="grid size-9 place-items-center rounded-lg bg-success/10 text-success">
              <Icon name="server" />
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
                description: "Deplogram will lose access to this NairaCloud account. Existing NairaCloud instances will not be deleted and their billing will continue under NairaCloud.",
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
              <Icon name="shield" size="sm" className="mt-0.5 shrink-0" />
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

      {connected && <NairaCloudCompute />}
    </>
  )
}

function NairaCloudCompute() {
  const connection = useNairaCloudConnection()
  const plans = useNairaCloudPlans(connection.data?.connected === true)
  const sshKeys = useNairaCloudSshKeys(connection.data?.connected === true)
  const instances = useNairaCloudInstances(connection.data?.connected === true)
  const create = useCreateNairaCloudInstance()
  const checkout = useCreateNairaCloudCheckout()
  const confirm = useConfirm()

  const [planId, setPlanId] = React.useState("")
  const [sshKeyId, setSshKeyId] = React.useState("")
  const [image, setImage] = React.useState("ubuntu-24.04")
  const [region, setRegion] = React.useState("")
  const [hostname, setHostname] = React.useState("")
  const [pendingCheckout, setPendingCheckout] = React.useState<{ id: string; hostname: string | null } | null>(null)

  React.useEffect(() => {
    if (!planId && plans.data?.length) setPlanId(plans.data[0].id)
  }, [planId, plans.data])
  React.useEffect(() => {
    if (!sshKeyId && sshKeys.data?.length) setSshKeyId(sshKeys.data[0].id)
  }, [sshKeyId, sshKeys.data])

  const selectedPlan = plans.data?.find((plan) => plan.id === planId)
  const selectedKey = sshKeys.data?.find((key) => key.id === sshKeyId)
  const regions = selectedPlan?.locations ?? []
  const availableImages = selectedPlan?.osOptions?.length ? selectedPlan.osOptions : images

  const createPending = () => {
    if (!selectedPlan || !selectedKey) return
    void confirm({
      title: "Create a NairaCloud compute instance?",
      description: `This creates a pending instance under your NairaCloud account using the ${selectedPlan.name} plan at ${naira(selectedPlan.priceNgn)} per month. No payment is taken by this step. You must continue to NairaCloud checkout and complete payment before provisioning.`,
      confirmLabel: "Create pending instance",
      action: async () => {
        try {
          const result = await create.mutateAsync({
            planId,
            sshKeyId,
            image,
            ...(region ? { region } : {}),
            ...(hostname.trim() ? { hostname: hostname.trim() } : {}),
          })
          setPendingCheckout({ id: result.instance.id, hostname: result.instance.hostname })
          notify.success("Pending instance created", { description: "Continue to NairaCloud checkout to pay and start provisioning." })
        } catch (error) {
          notify.error(error, { title: "Couldn't create the instance" })
        }
      },
    })
  }

  const continueCheckout = async () => {
    if (!pendingCheckout) return
    try {
      const result = await checkout.mutateAsync(pendingCheckout.id)
      window.location.assign(result.authorizationUrl)
    } catch (error) {
      notify.error(error, { title: "Couldn't start checkout" })
    }
  }

  return (
    <>
      <PageSection title="Create managed compute" description="Choose a NairaCloud plan and create an instance owned and billed by your linked NairaCloud account.">
        {plans.isPending || sshKeys.isPending ? (
          <Skeleton className="h-48 rounded-xl" />
        ) : plans.isError ? (
          <ErrorState size="compact" title="Couldn't load NairaCloud plans." onRetry={() => plans.refetch()} />
        ) : sshKeys.isError ? (
          <ErrorState size="compact" title="Couldn't load your NairaCloud SSH keys." onRetry={() => sshKeys.refetch()} />
        ) : !sshKeys.data?.length ? (
          <div className="surface-raised grid gap-2 rounded-xl border border-border/60 p-4">
            <p className="text-sm font-medium">Add an SSH key to NairaCloud first</p>
            <p className="text-sm text-muted-foreground">NairaCloud requires an SSH key when provisioning an instance. Add one to your NairaCloud account, then return here.</p>
            <a href="https://www.nairacloud.xyz/dashboard/ssh-keys" target="_blank" rel="noreferrer" className="text-sm underline underline-offset-4">Manage SSH keys <Icon name="external-link" size="xs" /></a>
          </div>
        ) : !plans.data?.length ? (
          <p className="surface-raised rounded-xl border border-border/60 p-4 text-sm text-muted-foreground">No NairaCloud compute plans are currently available.</p>
        ) : (
          <div className="surface-raised grid gap-4 rounded-xl border border-border/60 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1.5 text-sm">
                Compute plan
                <select value={planId} onChange={(event) => setPlanId(event.target.value)} className="h-10 rounded-lg border border-border bg-background px-3">
                  {plans.data.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} — {naira(plan.priceNgn)}/month</option>)}
                </select>
              </label>
              <label className="grid gap-1.5 text-sm">
                SSH key
                <select value={sshKeyId} onChange={(event) => setSshKeyId(event.target.value)} className="h-10 rounded-lg border border-border bg-background px-3">
                  {sshKeys.data.map((key) => <option key={key.id} value={key.id}>{key.name} {key.fingerprint ? `· ${key.fingerprint}` : ""}</option>)}
                </select>
              </label>
              <label className="grid gap-1.5 text-sm">
                Operating system
                <select value={image} onChange={(event) => setImage(event.target.value)} className="h-10 rounded-lg border border-border bg-background px-3">
                  {availableImages.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </label>
              {regions.length > 0 && (
                <label className="grid gap-1.5 text-sm">
                  Region
                  <select value={region || regions[0]} onChange={(event) => setRegion(event.target.value)} className="h-10 rounded-lg border border-border bg-background px-3">
                    {regions.map((item) => <option key={item} value={item}>{item}</option>)}
                  </select>
                </label>
              )}
              <label className="grid gap-1.5 text-sm sm:col-span-2">
                Hostname (optional)
                <input value={hostname} onChange={(event) => setHostname(event.target.value.toLowerCase())} maxLength={32} placeholder="api-prod" className="h-10 rounded-lg border border-border bg-background px-3 font-mono" />
              </label>
            </div>
            {selectedPlan && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
                <div className="text-sm">
                  <p className="font-medium">{selectedPlan.cpu ?? "—"} vCPU · {selectedPlan.ramMb ? `${(selectedPlan.ramMb / 1024).toFixed(1)} GB RAM` : "RAM n/a"} · {selectedPlan.storageGb ?? "—"} GB storage</p>
                  <p className="text-xs text-muted-foreground">Billed by NairaCloud · {naira(selectedPlan.priceNgn)} per month</p>
                </div>
                <Button size="sm" loading={create.isPending} disabled={!selectedPlan.priceNgn || !selectedKey} onClick={createPending}>
                  Create pending instance
                </Button>
              </div>
            )}
          </div>
        )}
        {pendingCheckout && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning/5 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">Payment required{pendingCheckout.hostname ? ` · ${pendingCheckout.hostname}` : ""}</p>
              <p className="text-xs text-muted-foreground">Instance {pendingCheckout.id} is pending. Complete NairaCloud checkout to begin provisioning.</p>
            </div>
            <Button size="sm" loading={checkout.isPending} onClick={() => void continueCheckout()}>
              Continue to checkout <Icon name="external-link" size="xs" />
            </Button>
          </div>
        )}
      </PageSection>

      <PageSection title="Your NairaCloud instances" description="Instances belonging to the linked NairaCloud account.">
        {instances.isPending ? (
          <Skeleton className="h-24 rounded-xl" />
        ) : instances.isError ? (
          <ErrorState size="compact" title="Couldn't load your NairaCloud instances." onRetry={() => instances.refetch()} />
        ) : !instances.data.items.length ? (
          <p className="surface-raised rounded-xl border border-border/60 p-4 text-sm text-muted-foreground">No instances found in this NairaCloud account yet.</p>
        ) : (
          <ul className="surface-raised divide-y divide-border/50 overflow-hidden rounded-xl">
            {instances.data.items.map((instance) => (
              <li key={instance.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground"><Icon name="server" /></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{instance.hostname || instance.id}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">{instance.plan?.name ?? instance.id}{instance.region ? ` · ${instance.region}` : ""}{instance.ip ? ` · ${instance.ip}` : ""}</p>
                </div>
                <span className="rounded-full border border-border px-2 py-1 text-xs">{instance.status}</span>
              </li>
            ))}
          </ul>
        )}
      </PageSection>
    </>
  )
}

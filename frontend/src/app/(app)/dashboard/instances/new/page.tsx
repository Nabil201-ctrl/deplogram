"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { cn } from "@/lib/utils"
import { ngn } from "@/lib/plans"
import { useCreateInstance, useInstancePlans, type Plan } from "@/features/instances/instances"
import { Page, PageHeader, PageSection } from "@/components/app-shell/page"
import { EmptyState } from "@/components/app-shell/empty-state"
import { ErrorState } from "@/components/app-shell/error-state"
import { notify } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { SettingRow, SettingsTable, settingInputClass } from "@/components/shared/settings-table"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"

import { ServerStack } from "@/features/infrastructure/components/resource-ui"
import { formatRam } from "@/features/instances/presentation"

const IMAGES = [
  { value: "ubuntu-24.04", label: "Ubuntu 24.04 LTS", desc: "Recommended" },
  { value: "ubuntu-22.04", label: "Ubuntu 22.04 LTS", desc: "Stable LTS" },
  { value: "debian-12", label: "Debian 12", desc: "Bookworm" },
] as const

function PlanTile({ plan, selected, disabled, onSelect }: { plan: Plan; selected: boolean; disabled: boolean; onSelect: () => void }) {
  const isFree = plan.priceNgn === 0
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "surface-raised relative flex h-full min-w-0 flex-col gap-3 overflow-hidden rounded-xl p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-60",
        selected ? "workspace-grid ring-1 ring-brand/70" : "hover:bg-foreground/[0.02]",
      )}
    >
      {selected && <span aria-hidden className="metal-brand absolute inset-x-0 top-0 h-[3px]" />}
      <div className="flex w-full min-w-0 flex-wrap items-start justify-between gap-2">
        <span className="truncate text-sm font-medium text-foreground" title={plan.name}>
          {plan.name}
        </span>
        {!plan.dedicated && (
          <span className="shrink-0 font-mono text-sm font-medium tabular-nums text-foreground">
            {isFree ? "Free" : ngn(plan.priceNgn)}
            {!isFree && <span className="font-sans text-xs font-normal text-muted-foreground">/mo</span>}
          </span>
        )}
      </div>

      <dl className="grid w-full gap-1.5 border-t border-border/50 pt-2.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">CPU</dt>
          <dd className="font-mono tabular-nums text-foreground">{plan.cpu} vCPU</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">Memory</dt>
          <dd className="font-mono tabular-nums text-foreground">{formatRam(plan.ramMb)}</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">Storage</dt>
          <dd className="font-mono tabular-nums text-foreground">{plan.storageGb} GB</dd>
        </div>
      </dl>
    </button>
  )
}

export default function NewInstancePage() {
  const { data: plans, isPending: plansPending, error: plansError, refetch } = useInstancePlans()
  const createInstance = useCreateInstance()
  const router = useRouter()

  const [planId, setPlanId] = React.useState("")
  const [image, setImage] = React.useState<string>("ubuntu-24.04")
  const [hostname, setHostname] = React.useState("")
  const [rootPassword, setRootPassword] = React.useState("")
  const [authMethod, setAuthMethod] = React.useState<"ssh-key" | "password">("ssh-key")
  const [hostnameError, setHostnameError] = React.useState<string | null>(null)

  const availablePlans = plans ?? []

  React.useEffect(() => {
    if (!planId && availablePlans.length > 0) {
      setPlanId(availablePlans[0]._id)
    }
  }, [planId, availablePlans])

  const selectedPlan = availablePlans.find((p) => p._id === planId)
  const selectedImage = IMAGES.find((i) => i.value === image)
  const isSshKey = authMethod === "ssh-key"

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setHostnameError(null)
    if (!planId) {
      notify.error("Select a plan before creating an instance.")
      return
    }
    const cleanHost = hostname.trim()
    if (cleanHost && cleanHost.length < 3) {
      setHostnameError("Enter at least 3 characters, or leave blank to auto-generate.")
      return
    }
    try {
      const created = await createInstance.mutateAsync({
        planId,
        image,
        ...(cleanHost ? { hostname: cleanHost } : {}),
        ...(!isSshKey && rootPassword ? { rootPassword } : {}),
      })
          const instanceId = created?.instance?.deplogramResourceId || created?.instance?.id || created?.id
      router.push(instanceId ? `/dashboard/instances/${instanceId}` : "/dashboard/instances")
    } catch (caught) {
      notify.error(caught instanceof Error ? caught : new Error(String(caught)), {
        title: "Couldn't provision this instance.",
      })
    }
  }

  return (
    <Page width="wide">
      <PageHeader
        back={{ label: "Instances", href: "/dashboard/instances" }}
        title="Create instance"
        description="Choose a plan, configure the operating system, and review how you’ll sign in."
      />

      {plansPending ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="grid gap-4">
            <Skeleton className="h-56 rounded-2xl" />
            <Skeleton className="h-48 rounded-2xl" />
          </div>
          <Skeleton className="h-72 rounded-2xl" />
        </div>
      ) : plansError ? (
        <ErrorState title="Instance plans didn't load." onRetry={() => refetch()} />
      ) : availablePlans.length === 0 ? (
        <EmptyState
          icon="server"
          title="No instance plans available."
          description="Check back shortly or contact support to enable plans for this workspace."
        />
      ) : (
        <form onSubmit={submit} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          <div className="grid min-w-0 gap-6">
            <PageSection title="Choose a plan" description="Compare CPU, memory, storage, and monthly cost.">
              <div className="rounded-2xl border border-border/70 bg-card p-3">
                <div className="grid auto-rows-fr grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
                  {availablePlans.map((plan) => (
                    <PlanTile
                      key={plan._id}
                      plan={plan}
                      selected={planId === plan._id}
                      disabled={createInstance.isPending}
                      onSelect={() => setPlanId(plan._id)}
                    />
                  ))}
                </div>
              </div>
            </PageSection>

            <PageSection title="Configuration" description="Operating system, hostname, and login access.">
              <div className="rounded-2xl border border-border/70 bg-card p-1.5">
                <SettingsTable>
                  <SettingRow label="Hostname" htmlFor="instance-hostname" error={hostnameError ?? undefined}>
                    <input
                      id="instance-hostname"
                      value={hostname}
                      onChange={(e) => {
                        setHostname(e.target.value)
                        if (hostnameError) setHostnameError(null)
                      }}
                      disabled={createInstance.isPending}
                      maxLength={32}
                      placeholder="web-01 (optional)"
                      autoComplete="off"
                      spellCheck={false}
                      className={settingInputClass}
                    />
                  </SettingRow>

                  <SettingRow label="Image">
                    <Select value={image} onValueChange={(value) => setImage(value || "ubuntu-24.04")} disabled={createInstance.isPending}>
                      <SelectTrigger size="sm" className="w-full max-w-xs">
                        <SelectValue>{selectedImage ? `${selectedImage.label} · ${selectedImage.desc}` : image}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {IMAGES.map((img) => (
                          <SelectItem key={img.value} value={img.value}>
                            {img.label} · {img.desc}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </SettingRow>

                  <SettingRow label="Access">
                    <Segmented
                      label="Authentication method"
                      value={authMethod}
                      onChange={setAuthMethod}
                      options={[
                        { value: "ssh-key", label: "SSH key" },
                        { value: "password", label: "Root password" },
                      ]}
                    />
                  </SettingRow>

                  {isSshKey ? (
                    <SettingRow label="Keys">
                      <span className="flex flex-wrap items-center gap-2 px-2 text-xs text-muted-foreground">
                        <span>Uses your workspace SSH keys.</span>
                        <Link href="/dashboard/infrastructure/ssh-keys" className="text-foreground underline underline-offset-4 hover:text-brand-ink">
                          Manage SSH keys →
                        </Link>
                      </span>
                    </SettingRow>
                  ) : (
                    <SettingRow label="Root password" htmlFor="instance-root-password">
                      <input
                        id="instance-root-password"
                        type="password"
                        value={rootPassword}
                        onChange={(e) => setRootPassword(e.target.value)}
                        disabled={createInstance.isPending}
                        minLength={8}
                        maxLength={128}
                        autoComplete="new-password"
                        placeholder="Leave blank to generate a strong password"
                        className={settingInputClass}
                      />
                    </SettingRow>
                  )}
                </SettingsTable>
              </div>
            </PageSection>
          </div>

          <aside className="grid min-w-0 grid-cols-1 gap-4 overflow-hidden rounded-2xl border border-border/70 bg-card p-4 shadow-sm xl:sticky xl:top-6">
            <div className="workspace-grid surface-band -mx-4 -mt-4 flex items-center justify-between border-b border-border/70 px-5 py-2">
              <h2 className="text-base font-medium tracking-tight">Instance summary</h2>
              <ServerStack className="w-24" />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-muted-foreground">Plan</span>
              {selectedPlan && (
                <span className="surface-sunken rounded-full px-2.5 py-0.5 font-mono text-[0.6875rem] text-muted-foreground">
                  {selectedPlan.name}
                </span>
              )}
            </div>

            {selectedPlan ? (
              <dl className="surface-raised grid divide-y divide-border/50 rounded-xl text-xs">
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <dt className="text-muted-foreground">Resources</dt>
                  <dd className="font-mono tabular-nums text-foreground">
                    {selectedPlan.cpu} vCPU · {formatRam(selectedPlan.ramMb)} · {selectedPlan.storageGb} GB
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <dt className="text-muted-foreground">Image</dt>
                  <dd className="truncate text-foreground">{selectedImage?.label ?? image}</dd>
                </div>
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <dt className="text-muted-foreground">Hostname</dt>
                  <dd className="break-all text-right text-foreground">{hostname.trim() || "Auto-generated"}</dd>
                </div>
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <dt className="text-muted-foreground">Access</dt>
                  <dd className="text-foreground">{isSshKey ? "SSH key" : "Root password"}</dd>
                </div>
                {!selectedPlan.dedicated && (
                  <div className="surface-band flex items-center justify-between gap-3 rounded-b-xl px-3.5 py-3">
                    <dt className="font-medium text-foreground">Monthly</dt>
                    <dd className="font-mono text-sm font-medium tabular-nums text-foreground">
                      {selectedPlan.priceNgn === 0 ? "Free" : `${ngn(selectedPlan.priceNgn)}/mo`}
                    </dd>
                  </div>
                )}
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">Select a plan to review your configuration.</p>
            )}

            <Button type="submit" className="w-full" loading={createInstance.isPending} disabled={createInstance.isPending || !planId}>
              <Icon name="server" /> Create instance
            </Button>

            <p className="text-xs leading-relaxed text-muted-foreground">Provisioning starts when you create the instance.</p>
          </aside>
        </form>
      )}
    </Page>
  )
}

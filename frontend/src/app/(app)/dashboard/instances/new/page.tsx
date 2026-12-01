"use client"

import * as React from "react"
import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Icon } from "@/components/shared/icon"
import { cn } from "@/lib/utils"
import { useInstancePlans, useCreateInstance } from "@/features/instances/instances"
import { notify } from "@/components/feedback"

const IMAGES = [
  { value: "ubuntu-24.04", label: "Ubuntu 24.04", desc: "LTS release, recommended", icon: "server" },
  { value: "ubuntu-22.04", label: "Ubuntu 22.04", desc: "Stable LTS", icon: "server" },
  { value: "debian-12", label: "Debian 12", desc: "Rock solid", icon: "server" },
] as const

export default function NewInstancePage() {
  const { data: plans, isPending: plansPending } = useInstancePlans()
  const createInstance = useCreateInstance()
  const router = useRouter()

  const [planId, setPlanId] = useState("")
  const [image, setImage] = useState("ubuntu-24.04")
  const [hostname, setHostname] = useState("")
  const [rootPassword, setRootPassword] = useState("")
  const [authMethod, setAuthMethod] = useState<"ssh-key" | "password">("ssh-key")

  const availablePlans = plans ?? []

  const create = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!planId) {
      notify.error("Please select a plan")
      return
    }
    if (!hostname || hostname.trim().length < 3) {
      notify.error("Please enter a valid hostname (at least 3 characters)")
      return
    }
    try {
      const created = await createInstance.mutateAsync({
        planId,
        image,
        ...(hostname.trim() ? { hostname: hostname.trim() } : {}),
        ...(rootPassword ? { rootPassword } : {}),
      })
      const instanceId = created?.instance?.id || created?.id
      if (instanceId) {
        notify.success("Instance provisioning started")
        router.push(`/dashboard/instances/${instanceId}`)
      } else {
        notify.success("Instance provisioning started")
        router.push("/dashboard/instances")
      }
    } catch (err) {
      notify.error(err instanceof Error ? err : new Error(String(err)), {
        title: "Couldn't provision this instance.",
      })
    }
  }

  const selectedPlan = availablePlans.find((p) => p._id === planId)
  const isSshKey = authMethod === "ssh-key"

  if (plansPending) {
    return (
      <Page width="wide">
        <PageHeader
          title="Create instance"
          description="Provision a new virtual private server in your workspace."
        />
        <Skeleton className="h-[600px] rounded-xl" />
      </Page>
    )
  }

  return (
    <Page width="wide">
      <PageHeader
        title="Create instance"
        description="Provision a new virtual private server in your workspace."
        actions={
          <Link href="/dashboard/instances" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
            Back to instances
          </Link>
        }
      />

      <form onSubmit={create} className="grid gap-6 md:gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)] lg:items-start lg:gap-10 xl:gap-14">
        <div className="flex min-w-0 flex-col gap-6 lg:order-1">

          {/* Hostname */}
          <div className="flex flex-col gap-2">
            <label className="text-sm font-medium text-text">Hostname</label>
            <Input
              value={hostname}
              onChange={(e) => setHostname(e.target.value)}
              disabled={createInstance.isPending}
              minLength={3}
              maxLength={32}
              placeholder="web-01"
              className="h-10 rounded-lg border border-border bg-background px-3 font-normal"
            />
            <span className="text-xs text-muted-foreground">
              Leave blank and we’ll generate one for you.
            </span>
          </div>

          {/* Authentication */}
          <div className="flex flex-col gap-3">
            <label className="text-sm font-medium text-text">Authentication</label>
            <div className="grid gap-3 sm:grid-cols-2">
              <Card
                onClick={() => setAuthMethod("ssh-key")}
                className={cn(
                  "cursor-pointer transition-colors",
                  isSshKey
                    ? "ring-2 ring-brand border-brand bg-card/50"
                    : "border-border-subtle hover:border-border/60 hover:bg-surface/50",
                )}
              >
                <CardContent className="flex items-center gap-3 p-3.5 sm:p-4">
                  <Icon name="key-round" size="sm" className="shrink-0 text-text-muted" />
                  <div className="min-w-0 flex flex-col gap-0.5">
                    <span className="text-sm font-medium text-text">SSH key</span>
                    <span className="text-xs text-text-muted">Connect with your SSH key</span>
                  </div>
                </CardContent>
              </Card>
              <Card
                onClick={() => setAuthMethod("password")}
                className={cn(
                  "cursor-pointer transition-colors",
                  !isSshKey
                    ? "ring-2 ring-brand border-brand bg-card/50"
                    : "border-border-subtle hover:border-border/60 hover:bg-surface/50",
                )}
              >
                <CardContent className="flex items-center gap-3 p-3.5 sm:p-4">
                  <Icon name="shield" size="sm" className="shrink-0 text-text-muted" />
                  <div className="min-w-0 flex flex-col gap-0.5">
                    <span className="text-sm font-medium text-text">Root password</span>
                    <span className="text-xs text-text-muted">Set or generate a root password</span>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>

          {/* Plan selection cards */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                <label className="text-sm font-medium text-text">Plan</label>
                {selectedPlan && (
                  <span className="text-xs text-text-muted">
                    {selectedPlan.cpu} vCPU · {selectedPlan.ramMb} MB · {selectedPlan.storageGb} GB
                  </span>
                )}
              </div>
            </div>
            <div className="grid auto-rows-fr gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {availablePlans.map((p) => {
                const selected = planId === p._id
                return (
                  <Card
                    key={p._id}
                    onClick={() => setPlanId(p._id)}
                    aria-disabled={createInstance.isPending}
                    className={cn(
                      "h-full transition-colors",
                      createInstance.isPending
                        ? "cursor-not-allowed opacity-75"
                        : "cursor-pointer",
                      selected
                        ? "ring-2 ring-brand border-brand bg-card/50"
                        : "border-border-subtle hover:border-border/60 hover:bg-surface/50",
                    )}
                  >
                    <CardContent className="flex h-full flex-col gap-3 p-3.5 sm:p-4">
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <CardTitle className="min-w-0 truncate text-sm font-medium text-text" title={p.name}>
                          {p.name}
                        </CardTitle>
                        {!p.dedicated && (
                          <span className="shrink-0 text-sm font-medium tabular-nums text-text">
                            NGN {p.priceNgn}<span className="text-xs font-normal text-text-muted">/mo</span>
                          </span>
                        )}
                      </div>
                      <div className="grid gap-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-text-muted">CPU</span>
                          <span className="tabular-nums text-text">{p.cpu} vCPU</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-text-muted">RAM</span>
                          <span className="tabular-nums text-text">{p.ramMb} MB</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-text-muted">Storage</span>
                          <span className="tabular-nums text-text">{p.storageGb} GB</span>
                        </div>
                      </div>
                      <div className="mt-auto pt-1">
                        <span className="inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium bg-surface text-text-muted">
                          No Docker
                        </span>
                      </div>
                    </CardContent>
                  </Card>
                )
              })}
              {!planId && (
                <span className="text-xs text-destructive">Select a plan</span>
              )}
            </div>
          </div>

          {/* Image selection */}
          <div className="flex flex-col gap-3">
            <label className="grid gap-1.5 text-sm font-medium">
              Operating system image
              <Select value={image} onValueChange={(value) => setImage(value ?? "")} disabled={createInstance.isPending}>
                <SelectTrigger className="h-10 rounded-lg border border-border bg-background px-3 font-normal">
                  <SelectValue>{image}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {IMAGES.map((img) => (
                    <SelectItem key={img.value} value={img.value}>
                      {img.label} · {img.desc}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>

          {/* Password field */}
          {!isSshKey && (
            <div className="flex flex-col gap-2">
              <label className="grid gap-1.5 text-sm font-medium">
                Root password
                <Input
                  value={rootPassword}
                  onChange={(e) => setRootPassword(e.target.value)}
                  disabled={createInstance.isPending}
                  type="password"
                  minLength={8}
                  maxLength={128}
                  placeholder="Generate one automatically"
                  className="h-10 rounded-lg border border-border bg-background px-3 font-normal"
                />
                <span className="text-xs text-text-muted">
                  Leave blank and we’ll generate a strong password for you.
                </span>
              </label>
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground">
              The instance will start provisioning immediately after creation.
            </span>
            <Button
              type="submit"
              loading={createInstance.isPending}
              disabled={createInstance.isPending || !planId || availablePlans.length === 0}
              className="w-full"
            >
              Create instance
            </Button>
          </div>
        </div>

        {/* Right Column: Order Summary */}
        <aside className="order-2 w-full self-start lg:order-2 lg:sticky lg:top-[max(1rem,calc(50vh-11rem))]">
          <Card className="rounded-lg border border-border/60 p-4">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm font-medium">
                <Icon name="list" size="sm" /> Order summary
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              {!selectedPlan ? (
                <p className="text-sm text-muted-foreground">
                  Select a plan on the left. Your order summary stays here as you configure the instance.
                </p>
              ) : (
                <div className="space-y-2 text-sm">
                  <div className="flex min-w-0 justify-between gap-3 text-text-muted">
                    <span className="shrink-0">Plan</span>
                    <span className="min-w-0 truncate text-right text-text" title={selectedPlan.name}>
                      {selectedPlan.name}
                    </span>
                  </div>
                  <div className="flex min-w-0 justify-between gap-3 text-text-muted">
                    <span className="shrink-0">Resources</span>
                    <span className="min-w-0 truncate text-right text-text tabular-nums">
                      {selectedPlan.cpu} vCPU · {selectedPlan.ramMb} MB · {selectedPlan.storageGb} GB
                    </span>
                  </div>
                  <div className="flex min-w-0 justify-between gap-3 text-text-muted">
                    <span className="shrink-0">Image</span>
                    <span className="min-w-0 truncate text-right text-text">
                      {IMAGES.find((i) => i.value === image)?.label ?? image}
                    </span>
                  </div>
                  <div className="flex min-w-0 justify-between gap-3 text-text-muted">
                    <span className="shrink-0">Hostname</span>
                    <span className="min-w-0 truncate text-right font-mono text-xs text-text" title={hostname || undefined}>
                      {hostname || "—"}
                    </span>
                  </div>
                  <div className="flex min-w-0 justify-between gap-3 text-text-muted">
                    <span className="shrink-0">Authentication</span>
                    <span className="min-w-0 truncate text-right text-text">
                      {isSshKey ? "SSH key" : "Root password"}
                    </span>
                  </div>
                  <div className="mt-1 flex justify-between border-t border-border pt-2">
                    <span className="font-medium text-text">Monthly</span>
                    {!selectedPlan.dedicated && (
                      <span className="font-medium tabular-nums text-text">NGN {selectedPlan.priceNgn}/mo</span>
                    )}
                  </div>
                  {selectedPlan.priceNgn === 0 && !selectedPlan.dedicated && (
                    <div className="flex justify-between text-xs text-success">
                      <span>Free plan</span>
                      <span>No checkout required</span>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </aside>
      </form>
    </Page>
  )
}

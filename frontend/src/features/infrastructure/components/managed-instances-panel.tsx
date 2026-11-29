"use client"

import * as React from "react"
import { z } from "zod"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import { notify } from "@/components/feedback"
import { apiFetch } from "@/lib/api-client"

const planSchema = z.object({
  _id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().optional().nullable(),
  cpu: z.number(),
  ramMb: z.number(),
  storageGb: z.number(),
  priceNgn: z.number(),
}).passthrough()
const plansSchema = z.array(planSchema)
type Plan = z.infer<typeof planSchema>

const instanceSchema = z.object({
  id: z.string(),
  hostname: z.string().optional().nullable(),
  image: z.string().optional().nullable(),
  status: z.string(),
  ip: z.string().optional().nullable(),
  plan: z.object({
    name: z.string().optional(),
    slug: z.string().optional(),
    cpu: z.number().optional(),
    ramMb: z.number().optional(),
    storageGb: z.number().optional(),
    priceNgn: z.number().optional(),
  }).passthrough().nullable().optional(),
}).passthrough()
const listSchema = z.object({
  items: z.array(instanceSchema),
  meta: z.unknown().optional(),
})
type ManagedInstance = z.infer<typeof instanceSchema>

const createResultSchema = z.object({
  instance: instanceSchema,
  credentials: z.object({ username: z.string(), password: z.string() }),
  billing: z.object({ principal: z.string(), mode: z.string() }),
}).passthrough()

const usageSchema = z.object({
  period: z.object({ start: z.string(), asOf: z.string() }),
  totals: z.object({
    instances: z.number(),
    running: z.number(),
    samples: z.number(),
    estimatedMonthlyNgn: z.number(),
  }),
}).passthrough()

function money(value: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  }).format(value)
}

export function ManagedInstancesPanel() {
  const [plans, setPlans] = React.useState<Plan[]>([])
  const [instances, setInstances] = React.useState<ManagedInstance[]>([])
  const [usage, setUsage] = React.useState<z.infer<typeof usageSchema> | null>(null)
  const [planId, setPlanId] = React.useState("")
  const [image, setImage] = React.useState("ubuntu-24.04")
  const [hostname, setHostname] = React.useState("")
  const [rootPassword, setRootPassword] = React.useState("")
  const [loading, setLoading] = React.useState(true)
  const [creating, setCreating] = React.useState(false)
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [oneTimeCredentials, setOneTimeCredentials] = React.useState<{ username: string; password: string } | null>(null)

  const load = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [availablePlans, listed, reconciled] = await Promise.all([
        apiFetch("/v1/infrastructure/instances/plans", { method: "GET", schema: plansSchema }),
        apiFetch("/v1/infrastructure/instances", { method: "GET", schema: listSchema }),
        apiFetch("/v1/infrastructure/instances/usage", { method: "GET", schema: usageSchema }),
      ])
      setPlans(availablePlans)
      setInstances(listed.items)
      setUsage(reconciled)
      setPlanId((current) => current || availablePlans[0]?._id || "")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't load managed compute.")
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => { void load() }, [load])

  const create = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!planId) return
    setCreating(true)
    setError(null)
    setOneTimeCredentials(null)
    try {
      const result = await apiFetch("/v1/infrastructure/instances", {
        method: "POST",
        json: {
          planId,
          image,
          imageType: "os",
          ...(hostname.trim() ? { hostname: hostname.trim() } : {}),
          ...(rootPassword ? { rootPassword } : {}),
        },
        schema: createResultSchema,
      })
      setOneTimeCredentials(result.credentials)
      setHostname("")
      setRootPassword("")
      notify.success("Instance provisioning has been queued.")
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't provision this instance.")
    } finally {
      setCreating(false)
    }
  }

  const action = async (instance: ManagedInstance, actionName: "start" | "stop" | "restart") => {
    setBusyId(instance.id)
    setError(null)
    try {
      await apiFetch(`/v1/infrastructure/instances/${encodeURIComponent(instance.id)}/actions`, {
        method: "POST",
        json: { action: actionName },
        schema: z.unknown(),
      })
      notify.success(`Instance ${actionName} request queued.`)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Couldn't ${actionName} this instance.`)
    } finally {
      setBusyId(null)
    }
  }

  const remove = async (instance: ManagedInstance) => {
    if (!window.confirm(`Delete instance ${instance.hostname || instance.id}? This cannot be undone.`)) return
    setBusyId(instance.id)
    setError(null)
    try {
      await apiFetch(`/v1/infrastructure/instances/${encodeURIComponent(instance.id)}`, {
        method: "DELETE",
        schema: z.unknown(),
      })
      notify.success("Instance deletion has been queued.")
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't delete this instance.")
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="grid gap-6">
      <section className="grid gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1">
            <h2 className="text-base font-medium">Managed instances</h2>
            <p className="text-sm text-muted-foreground">Provision and operate compute in this workspace. Deplogram handles the customer identity and billing relationship.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <Icon name="refresh" size="xs" /> Refresh
          </Button>
        </div>

        {usage && (
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-border/60 p-4 sm:grid-cols-4">
            <div><p className="text-xs text-muted-foreground">Instances</p><p className="mt-1 text-lg font-semibold">{usage.totals.instances}</p></div>
            <div><p className="text-xs text-muted-foreground">Running</p><p className="mt-1 text-lg font-semibold">{usage.totals.running}</p></div>
            <div><p className="text-xs text-muted-foreground">Usage samples</p><p className="mt-1 text-lg font-semibold">{usage.totals.samples.toLocaleString()}</p></div>
            <div><p className="text-xs text-muted-foreground">Estimated monthly compute</p><p className="mt-1 text-lg font-semibold">{money(usage.totals.estimatedMonthlyNgn)}</p></div>
          </div>
        )}

        <form onSubmit={create} className="surface-raised grid gap-3 rounded-xl border border-border/60 p-4 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm font-medium">
            Compute plan
            <select value={planId} onChange={(event) => setPlanId(event.target.value)} required disabled={loading || creating || plans.length === 0} className="h-10 rounded-lg border border-border bg-background px-3 font-normal">
              {plans.length === 0 && <option value="">No plans available</option>}
              {plans.map((plan) => <option key={plan._id} value={plan._id}>{plan.name} · {plan.cpu} vCPU · {Math.round(plan.ramMb / 1024 * 10) / 10} GB RAM · {money(plan.priceNgn)}/mo</option>)}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Operating system image
            <select value={image} onChange={(event) => setImage(event.target.value)} className="h-10 rounded-lg border border-border bg-background px-3 font-normal">
              <option value="ubuntu-24.04">Ubuntu 24.04</option>
              <option value="ubuntu-22.04">Ubuntu 22.04</option>
              <option value="debian-12">Debian 12</option>
              <option value="debian-11">Debian 11</option>
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Hostname (optional)
            <input value={hostname} onChange={(event) => setHostname(event.target.value)} minLength={3} maxLength={32} placeholder="api-prod-01" className="h-10 rounded-lg border border-border bg-background px-3 font-normal" />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Root password (optional)
            <input value={rootPassword} onChange={(event) => setRootPassword(event.target.value)} type="password" minLength={8} maxLength={128} placeholder="Generate one automatically" className="h-10 rounded-lg border border-border bg-background px-3 font-normal" />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
            <p className="text-xs text-muted-foreground">If omitted, a strong password is generated and shown once after creation.</p>
            <Button type="submit" size="sm" loading={creating} disabled={loading || creating || !planId}>
              <Icon name="plus" size="xs" /> Create instance
            </Button>
          </div>
        </form>

        {oneTimeCredentials && (
          <div className="grid gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4">
            <p className="text-sm font-medium">Save these initial credentials now</p>
            <p className="text-xs text-muted-foreground">The root password is shown once. Store it securely before leaving this page.</p>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <code className="rounded bg-muted px-2 py-1">{oneTimeCredentials.username}</code>
              <code className="min-w-0 break-all rounded bg-muted px-2 py-1">{oneTimeCredentials.password}</code>
              <Button size="xs" variant="outline" onClick={() => {
                void navigator.clipboard.writeText(`root\n${oneTimeCredentials.password}`).then(() => notify.success("Credentials copied.")).catch(() => notify.error("Clipboard access was blocked."))
              }}><Icon name="copy" size="xs" /> Copy</Button>
            </div>
          </div>
        )}
      </section>

      {error && <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</div>}

      <section className="grid gap-3">
        <div className="grid gap-1">
          <h3 className="text-base font-medium">Workspace instances</h3>
          <p className="text-sm text-muted-foreground">Only instances mapped to this Deplogram workspace are returned or controllable.</p>
        </div>
        {loading ? (
          <div className="rounded-xl border border-border/60 p-5 text-sm text-muted-foreground">Loading managed instances…</div>
        ) : instances.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-6 text-center">
            <Icon name="server" className="mx-auto mb-2 text-muted-foreground" size="lg" />
            <p className="text-sm font-medium">No managed instances yet</p>
            <p className="mt-1 text-sm text-muted-foreground">Create an instance above. It will appear here after NairaCloud accepts the provisioning request.</p>
          </div>
        ) : (
          <div className="grid gap-3">
            {instances.map((instance) => (
              <article key={instance.id} className="surface-raised grid gap-3 rounded-xl border border-border/60 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{instance.hostname || instance.id}</p>
                    <p className="text-xs text-muted-foreground">{instance.image || "Compute instance"}{instance.ip ? ` · ${instance.ip}` : ""}</p>
                  </div>
                  <span className="rounded-full border border-border bg-muted px-2 py-1 text-xs capitalize">{instance.status.toLowerCase()}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="xs" variant="outline" disabled={busyId !== null} loading={busyId === instance.id} onClick={() => void action(instance, "start")}>Start</Button>
                  <Button size="xs" variant="outline" disabled={busyId !== null} loading={busyId === instance.id} onClick={() => void action(instance, "stop")}>Stop</Button>
                  <Button size="xs" variant="outline" disabled={busyId !== null} loading={busyId === instance.id} onClick={() => void action(instance, "restart")}>Restart</Button>
                  <Button size="xs" variant="destructive" disabled={busyId !== null} loading={busyId === instance.id} onClick={() => void remove(instance)}>Delete</Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

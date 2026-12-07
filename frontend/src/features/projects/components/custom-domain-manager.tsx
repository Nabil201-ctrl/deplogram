"use client"

import * as React from "react"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"
import { cn } from "@/lib/utils"
import { notify } from "@/components/feedback"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { Icon } from "@/components/shared/icon"
import { Form, useZodForm } from "@/components/forms"

const domainSchema = z.object({
  domain: z.string().min(1, "Enter a domain name").refine(
    (d) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(d),
    "Enter a valid domain (e.g. example.com or www.example.com)"
  ),
})

function DomainBadge({ status }: { status: "pending" | "verified" | "failed" }) {
  const config: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
    pending: { label: "Pending", variant: "outline" },
    verified: { label: "Verified", variant: "secondary" },
    failed: { label: "Failed", variant: "destructive" },
  }
  const cfg = config[status]
  return (
    <Badge variant={cfg.variant} className="text-xs">
      <span className="flex items-center gap-1.5">
        {status === "verified" ? <Icon name="check" size="xs" /> : status === "failed" ? <Icon name="circle-alert" size="xs" /> : null}
        {cfg.label}
      </span>
    </Badge>
  )
}

function DnsRecord({ label, name, value }: { label: string; name: string | undefined; value: string | undefined }) {
  if (!name || !value) return null
  return (
    <div className="flex items-start gap-3 p-3 rounded-lg border border-border/60 bg-muted/40 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <div className="flex-1 min-w-0">
        <span className="block text-xs font-mono text-muted-foreground">{name}</span>
        <span className="block text-xs font-mono">{value}</span>
      </div>
    </div>
  )
}

export function CustomDomainManager({ project }: { project: { id: string; name: string; customDomains?: string[] | null } }) {
  const form = useZodForm(domainSchema, { defaultValues: { domain: "" } })
  const { register, formState } = form

  const domains: string[] = project.customDomains ?? []
  const [inputDomain, setInputDomain] = React.useState("")

  const addDomain = async () => {
    const value = inputDomain.trim().toLowerCase()
    if (!value) return
    try {
      await apiFetch(`/v1/projects/${project.id}/custom-domains`, {
        method: "PUT",
        json: { domains: [...domains, value] },
        schema: z.object({ id: z.string() }),
      })
      setInputDomain("")
      notify.success(`Added ${value}`, { description: "Configure your DNS records, then click Verify." })
    } catch {
      notify.error(`Failed to add ${value}`)
    }
  }

  const removeDomain = async (domain: string) => {
    try {
      await apiFetch(`/v1/projects/${project.id}/custom-domains/${encodeURIComponent(domain)}`, {
        method: "DELETE",
        schema: z.object({ id: z.string() }),
      })
      notify.success(`Removed ${domain}`)
    } catch {
      notify.error(`Failed to remove ${domain}`)
    }
  }

  const verifyDomains = async () => {
    try {
      await apiFetch(`/v1/projects/${project.id}/custom-domains/verify`, {
        method: "POST",
        schema: z.object({ id: z.string() }),
      })
      notify.success("Verified domains")
    } catch {
      notify.error("Verification failed")
    }
  }

  return (
    <section className="grid gap-4">
      <section className="border border-border/60 rounded-xl bg-card p-4">
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Custom domains</h2>
          <p className="text-xs text-muted-foreground">
            Add your own domain (e.g. shop.example.com). Point its DNS at your project, then verify.
          </p>
        </div>

        <Form form={form} onSubmit={async (values) => { await addDomain(); }} className="gap-3">
          <div className="flex items-center gap-2">
            <input
              {...register("domain")}
              placeholder="shop.example.com"
              className={settingInputClass("flex-1 rounded-l-none")}
            />
            <Button type="submit" disabled={formState.isSubmitting}>
              Add domain
            </Button>
          </div>
        </Form>

        {domains.length > 0 && (
          <div className="mt-4 border-t border-border/60 pt-4">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-medium">Your domains</h3>
              <Button variant="outline" size="sm" onClick={verifyDomains} disabled={false}>
                Verify DNS
              </Button>
            </div>
            <div className="space-y-2">
              {domains.map((d) => (
                <div key={d} className="flex items-center justify-between gap-4 p-2 rounded-lg border border-border/60 bg-muted/10">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-sm font-medium truncate">{d}</span>
                    <DomainBadge status="pending" />
                  </div>
                  <Button variant="destructive" size="sm" onClick={() => void removeDomain(d)}>
                    Remove
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {domains.length > 0 && (
        <section className="border border-border/60 rounded-xl bg-card p-4">
          <h2 className="text-sm font-medium mb-3">DNS setup</h2>
          <p className="text-xs text-muted-foreground mb-4">
            Add the following DNS records at your domain registrar. Verification may take a few minutes after DNS propagates.
          </p>
          {domains.map((d) => {
            const parts = d.split(".")
            const isRoot = parts.length === 2
            return (
              <div key={d} className="mb-4 border border-border/60 rounded-lg p-3">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-sm font-medium">{d}</span>
                </div>
                {isRoot ? (
                  <div className="space-y-1">
                    <DnsRecord label="A Record" name="@" value="1.2.3.4" />
                    <DnsRecord label="TXT Record" name="@" value={`deplogram-domain-verification=${d}`} />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <DnsRecord label="CNAME Record" name={parts[0]} value="app.deplogram.app" />
                    <DnsRecord label="TXT Record" name={`_deplogram.${parts[0]}`} value={`deplogram-domain-verification=${d}`} />
                  </div>
                )}
              </div>
            )
          })}
        </section>
      )}
    </section>
  )
}

function settingInputClass(extra: string = "") {
  return cn("flex-1 bg-background border border-input rounded-md px-3 py-2 text-sm ring-offset-background file:border-0 file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50", extra)
}

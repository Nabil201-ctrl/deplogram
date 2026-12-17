"use client"

import * as React from "react"
import { z } from "zod"

import { errorMessage, notify, useConfirm } from "@/components/feedback"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { StatusDot } from "@/components/shared/status-dot"
import { Form, useZodForm } from "@/components/forms"
import { useRemoveCustomDomain, useSetCustomDomains, useVerifyCustomDomains } from "@/features/projects/projects"

const domainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, "Enter a domain name")
    .refine(
      (d) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(d),
      "Enter a valid domain (e.g. shop.example.com)",
    ),
})

function DomainStatus({ status }: { status: "pending" | "verified" | "failed" }) {
  const tone = status === "verified" ? "success" : status === "failed" ? "danger" : "muted"
  const label = status === "verified" ? "Verified" : status === "failed" ? "Failed" : "Pending DNS"
  return (
    <span className="surface-sunken inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs text-muted-foreground">
      <StatusDot tone={tone} motion={status === "verified" ? "live" : "still"} size="sm" />
      <span>{label}</span>
    </span>
  )
}

function DnsRecordRow({ type, name, value }: { type: string; name: string; value: string }) {
  return (
    <div className="surface-sunken flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-xs">
      <span className="surface-band rounded-md px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium text-muted-foreground">{type}</span>
      <span className="text-muted-foreground [overflow-wrap:anywhere]">{name}</span>
      <span className="text-muted-foreground/50">→</span>
      <span className="min-w-0 flex-auto text-foreground [overflow-wrap:anywhere]" title={value}>
        {value}
      </span>
      <CopyButton value={value} label="Copy" />
    </div>
  )
}

export function CustomDomainManager({ project }: { project: { id: string; url: string | null; customDomains?: string[] | null } }) {
  const form = useZodForm(domainSchema, { defaultValues: { domain: "" } })
  const { register, formState } = form
  const setDomains = useSetCustomDomains(project.id)
  const removeDomainMutation = useRemoveCustomDomain(project.id)
  const verifyDomainsMutation = useVerifyCustomDomains(project.id)
  const confirm = useConfirm()

  const domains: string[] = project.customDomains ?? []

  const addDomain = async ({ domain }: { domain: string }) => {
    const value = domain.trim().toLowerCase()
    if (!value) return
    if (domains.includes(value)) {
      form.setError("domain", { message: `${value} is already attached to this project.` })
      return
    }
    try {
      await setDomains.mutateAsync([...domains, value])
      verifyDomainsMutation.reset()
      form.reset({ domain: "" })
      notify.success(`Added ${value}`, { description: "Add the DNS records below, then click Verify DNS." })
    } catch (caught) {
      notify.error(caught instanceof Error ? caught : new Error(errorMessage(caught)), { title: `Failed to add ${value}` })
    }
  }

  const removeDomain = (domain: string) => {
    void confirm({
      tone: "destructive",
      title: `Remove ${domain}?`,
      description: "Redeploy after removing this domain to update the live route.",
      confirmLabel: "Remove domain",
      action: async () => {
        await removeDomainMutation.mutateAsync(domain)
        verifyDomainsMutation.reset()
        notify.success(`Removed ${domain}`)
      },
    })
  }

  const verifyDomains = async () => {
    try {
      await verifyDomainsMutation.mutateAsync()
    } catch (caught) {
      notify.error(caught instanceof Error ? caught : new Error(errorMessage(caught)), { title: "Verification failed" })
    }
  }

  return (
    <section id="domains" className="grid min-w-0 scroll-mt-20 grid-cols-1 gap-4 rounded-2xl border border-border/70 bg-card p-4 target:border-brand/40 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="surface-raised grid size-9 shrink-0 place-items-center rounded-xl text-brand-ink"><Icon name="network" size="sm" /></span>
        <div className="grid gap-0.5">
          <h2 className="text-base font-medium tracking-tight">Custom domains</h2>
          <p className="text-sm text-muted-foreground">Add a domain, verify its DNS records, then redeploy to update the live site.</p>
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-3">
        <Form form={form} onSubmit={addDomain} className="gap-2">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              {...register("domain")}
              aria-label="Custom domain"
              placeholder="shop.example.com"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(formState.errors.domain)}
              className="flex-1 font-mono"
            />
            <Button type="submit" variant="outline" loading={setDomains.isPending || formState.isSubmitting}>
              <Icon name="plus" /> Add domain
            </Button>
          </div>
          {formState.errors.domain?.message && <p className="px-2 text-xs text-destructive">{formState.errors.domain.message}</p>}
        </Form>

        {domains.length > 0 && (
          <div className="grid grid-cols-1 gap-3 border-t border-border/50 pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Configured domains</h3>
              <Button variant="outline" size="sm" loading={verifyDomainsMutation.isPending} onClick={() => void verifyDomains()}>
                <Icon name="refresh" /> Verify DNS
              </Button>
            </div>

            <ul className="grid grid-cols-1 gap-2.5">
              {domains.map((d) => {
                const check = verifyDomainsMutation.data?.domainChecks.find(result => result.domain === d)
                return (
                  <li key={d} className="surface-raised grid grid-cols-1 gap-3 rounded-xl p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="truncate font-mono text-sm font-medium">{d}</span>
                        <DomainStatus status={check?.owned && check.routed ? "verified" : "pending"} />
                      </div>
                      <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={() => removeDomain(d)}>
                        <Icon name="trash" size="xs" /> Remove
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      <DnsRecordRow type="TXT" name={`_deplogram.${d}`} value={`deplogram-project=${project.id}`} />
                      {project.url ? <>
                        <DnsRecordRow type="CNAME" name={d} value={project.url} />
                        <p className="text-xs text-muted-foreground">For a zone apex, use an ALIAS, ANAME, or flattened CNAME pointing to the same host.</p>
                      </> : <p className="text-xs text-muted-foreground">Deploy the project to get its hosting target.</p>}
                      {check && <p className="text-xs text-muted-foreground">Ownership TXT {check.owned ? "matched" : "missing or incorrect"}. Hosting target {check.routed ? "matched" : "unconfirmed"}.</p>}
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  )
}

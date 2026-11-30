"use client"

import * as React from "react"
import { useState } from "react"
import Link from "next/link"

import { Page, PageHeader } from "@/components/app-shell/page"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { useInstances, type Instance } from "@/features/instances/instances"
import { useCreateMigration } from "@/features/migrations/migrations"
import { notify } from "@/components/feedback"

export default function NewMigrationPage() {
  const { data: instancesData, isPending: instancesPending } = useInstances()
  const runningInstances = (instancesData?.items ?? []).filter((instance: Instance) => instance.status === "running")
  const createMigration = useCreateMigration()

  const [authMethod, setAuthMethod] = useState<"ssh-key" | "ssh-password">("ssh-key")
  const [form, setForm] = useState({
    name: "",
    sourceHost: "",
    sourcePort: "22",
    username: "root",
    password: "",
    privateKey: "",
    passphrase: "",
    destinationInstanceId: "",
    label: "",
  })
  const [error, setError] = useState<string | null>(null)

  const set = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }))

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    const parsed = {
      name: form.name || undefined,
      sourceHost: form.sourceHost.trim(),
      sourcePort: Number(form.sourcePort) || 22,
      username: form.username.trim(),
      authMethod,
      password: authMethod === "ssh-password" ? form.password : undefined,
      privateKey: authMethod === "ssh-key" ? form.privateKey : undefined,
      passphrase: authMethod === "ssh-key" ? form.passphrase || undefined : undefined,
      destinationInstanceId: form.destinationInstanceId || undefined,
      label: form.label || undefined,
    }

    if (!parsed.sourceHost) {
      setError("Enter the source host")
      return
    }
    if (!parsed.username) {
      setError("Enter the SSH username")
      return
    }
    if (authMethod === "ssh-password" && !parsed.password) {
      setError("Enter the SSH password for the source server.")
      return
    }
    if (authMethod === "ssh-key" && !parsed.privateKey) {
      setError("Paste the private key for the source server.")
      return
    }
    try {
      await createMigration.mutateAsync(parsed)
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't create that migration.")
    }
  }

  return (
    <Page width="narrow">
      <PageHeader
        title="New migration"
        description="Connect to your existing server. We only read an inventory at this step — nothing is copied until you review and approve it."
        actions={
          <Link href="/dashboard/migrations" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
            Cancel
          </Link>
        }
      />

      {instancesPending ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <form onSubmit={submit} className="space-y-6 rounded-xl border border-border/60 p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-2 sm:col-span-2">
              <label className="grid gap-1.5 text-sm font-medium">
                Name (optional)
                <Input
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  placeholder="Old production server"
                  maxLength={80}
                  className="h-10 rounded-lg border border-border bg-background px-3 font-normal"
                />
              </label>
            </div>
            <div className="grid gap-2">
              <label className="grid gap-1.5 text-sm font-medium">
                Source host
                <Input
                  value={form.sourceHost}
                  onChange={(e) => set("sourceHost", e.target.value)}
                  placeholder="203.0.113.10"
                  required
                  autoComplete="off"
                  spellCheck={false}
                  className="h-10 rounded-lg border border-border bg-background px-3 font-normal"
                />
              </label>
            </div>
            <div className="grid gap-2">
              <label className="grid gap-1.5 text-sm font-medium">
                SSH port
                <Input
                  value={form.sourcePort}
                  onChange={(e) => set("sourcePort", e.target.value)}
                  inputMode="numeric"
                  placeholder="22"
                  className="h-10 rounded-lg border border-border bg-background px-3 font-normal"
                />
              </label>
            </div>
            <div className="grid gap-2">
              <label className="grid gap-1.5 text-sm font-medium">
                Username
                <Input
                  value={form.username}
                  onChange={(e) => set("username", e.target.value)}
                  placeholder="root"
                  required
                  autoComplete="off"
                  spellCheck={false}
                  className="h-10 rounded-lg border border-border bg-background px-3 font-normal"
                />
              </label>
            </div>
            <div className="grid gap-2 sm:col-span-2">
              <label className="grid gap-1.5 text-sm font-medium">
                Label (optional)
                <Input
                  value={form.label}
                  onChange={(e) => set("label", e.target.value)}
                  placeholder="old.example.com"
                  maxLength={200}
                  className="h-10 rounded-lg border border-border bg-background px-3 font-normal"
                />
              </label>
            </div>
            <div className="grid gap-2 sm:col-span-2">
              <label className="grid gap-1.5 text-sm font-medium">
                Destination instance (optional)
                <Select value={form.destinationInstanceId} onValueChange={(value) => set("destinationInstanceId", value ?? "")} disabled={createMigration.isPending}>
                  <SelectTrigger className="h-10 rounded-lg border border-border bg-background px-3 font-normal">
                    <SelectValue>{form.destinationInstanceId || "Choose during assessment"}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">Choose during assessment</SelectItem>
                    {runningInstances.map((instance) => (
                      <SelectItem key={instance.id} value={instance.id}>
                        {instance.hostname || instance.id} — {instance.image || "instance"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-muted-foreground">The migration runs into an existing running instance.</p>
              </label>
            </div>
          </div>

          <div className="space-y-3">
            <label className="text-sm font-medium">Authentication</label>
            <div className="flex gap-2">
              <Button type="button" variant={authMethod === "ssh-key" ? "default" : "outline"} size="sm" onClick={() => setAuthMethod("ssh-key")} disabled={createMigration.isPending}>
                SSH key
              </Button>
              <Button type="button" variant={authMethod === "ssh-password" ? "default" : "outline"} size="sm" onClick={() => setAuthMethod("ssh-password")} disabled={createMigration.isPending}>
                Password
              </Button>
            </div>

            {authMethod === "ssh-key" ? (
              <div className="grid gap-3">
                <div>
                  <label className="grid gap-1.5 text-sm font-medium">
                    Private key (PEM)
                    <textarea
                      value={form.privateKey}
                      onChange={(e) => set("privateKey", e.target.value)}
                      placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                      className="min-h-40 font-mono text-xs rounded-lg border border-border bg-background px-3 py-2 font-normal"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                </div>
                <div>
                  <label className="grid gap-1.5 text-sm font-medium">
                    Key passphrase (optional)
                    <Input type="password" value={form.passphrase} onChange={(e) => set("passphrase", e.target.value)} autoComplete="new-password" className="h-10 rounded-lg border border-border bg-background px-3 font-normal" />
                  </label>
                </div>
              </div>
            ) : (
              <div>
                <label className="grid gap-1.5 text-sm font-medium">
                  Temporary SSH password
                  <Input type="password" value={form.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" className="h-10 rounded-lg border border-border bg-background px-3 font-normal" />
                  <p className="mt-1 text-xs text-muted-foreground">Prefer a short-lived password or temporary account. Avoid pasting your permanent root password when an SSH key is an option.</p>
                </label>
              </div>
            )}
          </div>

          <div className="rounded-md border border-border/60 bg-muted/30 p-3 text-xs text-muted-foreground">
            Credentials are encrypted at rest, never shown again, and expire automatically. Discovery is read-only. We do not change DNS or stop your source server.
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}

          <div className="flex items-center justify-between gap-3">
            <Link href="/dashboard/migrations" className="text-sm font-medium underline underline-offset-4 hover:text-foreground">
              Cancel
            </Link>
            <Button type="submit" loading={createMigration.isPending} disabled={createMigration.isPending}>
              Create migration
            </Button>
          </div>
        </form>
      )}
    </Page>
  )
}

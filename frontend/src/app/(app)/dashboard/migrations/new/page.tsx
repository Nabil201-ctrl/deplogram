"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { cn } from "@/lib/utils"
import { useInstances, type Instance } from "@/features/instances/instances"
import { useCreateMigration } from "@/features/migrations/migrations"
import { Page, PageHeader, PageSection } from "@/components/app-shell/page"
import { notify } from "@/components/feedback"
import { ServerStack } from "@/features/infrastructure/components/resource-ui"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { SettingRow, SettingsTable, settingInputClass } from "@/components/shared/settings-table"
import { Button, buttonVariants } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"

export default function NewMigrationPage() {
  const router = useRouter()
  const { data: instancesData, isPending: instancesPending } = useInstances()
  const runningInstances = React.useMemo(
    () =>
      (instancesData?.items ?? []).filter((instance: Instance) =>
        ["RUNNING", "ACTIVE"].includes((instance.status ?? "").trim().toUpperCase()),
      ),
    [instancesData],
  )
  const createMigration = useCreateMigration()

  const [authMethod, setAuthMethod] = React.useState<"ssh-key" | "ssh-password">("ssh-key")
  const [form, setForm] = React.useState({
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
  const [error, setError] = React.useState<string | null>(null)

  const set = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }))
  const selectedDestination = runningInstances.find((i) => i.id === form.destinationInstanceId)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    const parsed = {
      name: form.name.trim() || undefined,
      sourceHost: form.sourceHost.trim(),
      sourcePort: Number(form.sourcePort) || 22,
      username: form.username.trim(),
      authMethod,
      password: authMethod === "ssh-password" ? form.password : undefined,
      privateKey: authMethod === "ssh-key" ? form.privateKey : undefined,
      passphrase: authMethod === "ssh-key" ? form.passphrase || undefined : undefined,
      destinationInstanceId: form.destinationInstanceId || undefined,
      label: form.label.trim() || undefined,
    }

    if (!parsed.sourceHost) return setError("Enter the source host or IP address.")
    if (!parsed.username) return setError("Enter the SSH username.")
    if (authMethod === "ssh-password" && !parsed.password) return setError("Enter the SSH password for the source server.")
    if (authMethod === "ssh-key" && !parsed.privateKey) return setError("Paste the SSH private key for the source server.")

    try {
      const created = await createMigration.mutateAsync(parsed)
      notify.success("Migration created")
      router.push(`/dashboard/migrations/${created.id}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "We couldn't create that migration.")
    }
  }

  return (
    <Page>
      <PageHeader
        back={{ label: "Migrations", href: "/dashboard/migrations" }}
        title="New migration"
        description="Connect the source server over SSH. Review the inventory before choosing what to move."
      />

      {instancesPending ? (
        <div className="grid gap-4">
          <Skeleton className="h-52 rounded-2xl" />
          <Skeleton className="h-52 rounded-2xl" />
        </div>
      ) : (
        <form onSubmit={submit} className="grid min-w-0 grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
          <div className="grid min-w-0 grid-cols-1 gap-6">
            <PageSection title="Source server" description="Enter the connection details for your current server.">
              <div className="rounded-2xl border border-border/70 bg-card p-1.5">
                <SettingsTable>
                  <SettingRow label="Name" htmlFor="mig-name">
                    <input
                      id="mig-name"
                      value={form.name}
                      onChange={(e) => set("name", e.target.value)}
                      placeholder="Old production server (optional)"
                      maxLength={80}
                      className={cn(settingInputClass, "font-sans")}
                    />
                  </SettingRow>
                  <SettingRow label="Host" htmlFor="mig-host">
                    <input
                      id="mig-host"
                      value={form.sourceHost}
                      onChange={(e) => set("sourceHost", e.target.value)}
                      placeholder="203.0.113.10"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      className={settingInputClass}
                    />
                  </SettingRow>
                  <SettingRow label="SSH port" htmlFor="mig-port">
                    <input
                      id="mig-port"
                      value={form.sourcePort}
                      onChange={(e) => set("sourcePort", e.target.value)}
                      inputMode="numeric"
                      placeholder="22"
                      className={cn(settingInputClass, "max-w-28")}
                    />
                  </SettingRow>
                  <SettingRow label="Username" htmlFor="mig-user">
                    <input
                      id="mig-user"
                      value={form.username}
                      onChange={(e) => set("username", e.target.value)}
                      placeholder="root"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      className={settingInputClass}
                    />
                  </SettingRow>
                  <SettingRow label="Label" htmlFor="mig-label">
                    <input
                      id="mig-label"
                      value={form.label}
                      onChange={(e) => set("label", e.target.value)}
                      placeholder="old.example.com (optional)"
                      maxLength={200}
                      className={settingInputClass}
                    />
                  </SettingRow>
                </SettingsTable>
              </div>
            </PageSection>

            <PageSection title="Authentication" description="Choose how Deplogram should sign in to the source server.">
              <div className="rounded-2xl border border-border/70 bg-card p-1.5">
                <SettingsTable>
                  <SettingRow label="Method">
                    <Segmented
                      label="SSH authentication method"
                      value={authMethod}
                      onChange={setAuthMethod}
                      options={[
                        { value: "ssh-key", label: "SSH key" },
                        { value: "ssh-password", label: "Password" },
                      ]}
                    />
                  </SettingRow>

                  {authMethod === "ssh-key" ? (
                    <>
                      <SettingRow label="Private key" htmlFor="mig-private-key">
                        <textarea
                          id="mig-private-key"
                          value={form.privateKey}
                          onChange={(e) => set("privateKey", e.target.value)}
                          placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                          rows={5}
                          autoComplete="off"
                          spellCheck={false}
                          className="surface-sunken min-h-36 w-full resize-y rounded-xl px-3 py-2.5 font-mono text-xs outline-none placeholder:text-muted-foreground/50 focus-visible:ring-2 focus-visible:ring-ring/50"
                        />
                      </SettingRow>
                      <SettingRow label="Passphrase" htmlFor="mig-passphrase">
                        <input
                          id="mig-passphrase"
                          type="password"
                          value={form.passphrase}
                          onChange={(e) => set("passphrase", e.target.value)}
                          autoComplete="new-password"
                          placeholder="Optional key passphrase"
                          className={settingInputClass}
                        />
                      </SettingRow>
                    </>
                  ) : (
                    <SettingRow label="SSH password" htmlFor="mig-password">
                      <div className="grid w-full gap-1">
                        <input
                          id="mig-password"
                          type="password"
                          value={form.password}
                          onChange={(e) => set("password", e.target.value)}
                          autoComplete="new-password"
                          placeholder="Temporary SSH password"
                          className={settingInputClass}
                        />
                        <p className="px-2 text-xs text-muted-foreground">
                          Prefer a short-lived password or temporary user when an SSH key isn&apos;t available.
                        </p>
                      </div>
                    </SettingRow>
                  )}
                </SettingsTable>
              </div>
            </PageSection>

            <PageSection title="Destination" description="Choose a running instance now or decide after discovery.">
              <div className="rounded-2xl border border-border/70 bg-card p-1.5">
                <SettingsTable>
                  <SettingRow label="Instance">
                    <Select
                      value={form.destinationInstanceId}
                      onValueChange={(value) => set("destinationInstanceId", value ?? "")}
                      disabled={createMigration.isPending}
                    >
                      <SelectTrigger size="sm" className="w-full max-w-sm">
                        <SelectValue>
                          {selectedDestination
                            ? `${selectedDestination.hostname || selectedDestination.id} — ${selectedDestination.image || "instance"}`
                            : "Choose during assessment"}
                        </SelectValue>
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
                  </SettingRow>
                </SettingsTable>
              </div>
            </PageSection>
          </div>

          <aside className="grid min-w-0 grid-cols-1 gap-4 overflow-hidden rounded-2xl border border-border/70 bg-card p-4 shadow-sm xl:sticky xl:top-6">
            <div className="workspace-grid surface-band -mx-4 -mt-4 flex items-center justify-between border-b border-border/70 px-5 py-2">
              <h2 className="text-base font-medium tracking-tight">Migration plan</h2>
              <ServerStack className="w-24" />
            </div>
            <dl className="surface-raised grid gap-4 rounded-xl p-4 text-sm">
              {[
                ["Source", form.sourceHost.trim() || "Enter a host or IP"],
                ["Authentication", authMethod === "ssh-key" ? "SSH key" : "Password"],
                ["Destination", selectedDestination?.hostname || selectedDestination?.id || "Choose during assessment"],
              ].map(([label, value]) => (
                <div key={label} className="grid gap-0.5">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="grid gap-1">
              <h3 className="flex items-center gap-2 text-sm font-medium"><Icon name="lock" size="xs" className="text-brand-ink" /> Read-only discovery</h3>
              <p className="text-xs leading-relaxed text-muted-foreground">Discovery checks your server without changing files or DNS. You approve the transfer separately.</p>
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <Link href="/dashboard/migrations" className={buttonVariants({ variant: "ghost" })}>
                Cancel
              </Link>
              <Button type="submit" loading={createMigration.isPending} disabled={createMigration.isPending}>
                <Icon name="arrow-up-right" /> Create migration
              </Button>
            </div>
          </aside>
        </form>
      )}
    </Page>
  )
}

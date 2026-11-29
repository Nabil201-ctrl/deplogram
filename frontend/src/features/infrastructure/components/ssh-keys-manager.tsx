"use client"

import * as React from "react"
import { z } from "zod"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import { notify } from "@/components/feedback"
import { apiFetch } from "@/lib/api-client"

const sshKeySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  publicKey: z.string(),
  fingerprint: z.string(),
  createdAt: z.string(),
})
const sshKeysSchema = z.array(sshKeySchema)
type SshKey = z.infer<typeof sshKeySchema>

export function InfrastructureSshKeysManager() {
  const [keys, setKeys] = React.useState<SshKey[]>([])
  const [name, setName] = React.useState("")
  const [publicKey, setPublicKey] = React.useState("")
  const [loading, setLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [deletingId, setDeletingId] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  const load = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await apiFetch("/v1/infrastructure/ssh-keys", { schema: sshKeysSchema, method: "GET" })
      setKeys(result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't load SSH keys.")
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => { void load() }, [load])

  const remove = async (key: SshKey) => {
    if (!window.confirm(`Remove the SSH key “${key.name}” from this workspace?`)) return
    setDeletingId(key.id)
    setError(null)
    try {
      await apiFetch(`/v1/infrastructure/ssh-keys/${encodeURIComponent(key.id)}`, {
        schema: z.null(),
        method: "DELETE",
      })
      setKeys((current) => current.filter((item) => item.id !== key.id))
      notify.success("SSH key removed from this workspace.")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't remove this SSH key.")
    } finally {
      setDeletingId(null)
    }
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const created = await apiFetch("/v1/infrastructure/ssh-keys", {
        schema: sshKeySchema,
        method: "POST",
        json: { name, publicKey },
      })
      setKeys((current) => [created, ...current])
      setName("")
      setPublicKey("")
      notify.success("SSH public key added to this workspace.")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't add this SSH key.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="grid gap-6">
      <section className="grid gap-3">
        <div className="grid gap-1">
          <h2 className="text-base font-medium">Add an SSH public key</h2>
          <p className="text-sm text-muted-foreground">Register a public key once and use it with compute resources in this Deplogram workspace. Never paste a private key here.</p>
        </div>
        <form onSubmit={submit} className="surface-raised grid gap-3 rounded-xl border border-border/60 p-4">
          <label className="grid gap-1.5 text-sm font-medium">
            Key name
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={64} required placeholder="Work laptop" className="h-10 rounded-lg border border-border bg-background px-3 font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            OpenSSH public key
            <textarea value={publicKey} onChange={(event) => setPublicKey(event.target.value)} required rows={4} spellCheck={false} placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA..." className="min-h-24 rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">Supports Ed25519, RSA, ECDSA and security-key OpenSSH public keys.</p>
            <Button type="submit" size="sm" loading={saving} disabled={!name.trim() || !publicKey.trim()}>
              <Icon name="plus" size="xs" /> Add key
            </Button>
          </div>
        </form>
      </section>

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          <span>{error}</span>
          <Button variant="outline" size="xs" onClick={() => void load()}>Retry</Button>
        </div>
      )}

      <section className="grid gap-3">
        <div className="flex items-end justify-between gap-3">
          <div className="grid gap-1">
            <h2 className="text-base font-medium">Workspace keys</h2>
            <p className="text-sm text-muted-foreground">Only members of this workspace can use these registered keys.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <Icon name="refresh" size="xs" /> Refresh
          </Button>
        </div>

        {loading ? (
          <div className="rounded-xl border border-border/60 p-5 text-sm text-muted-foreground">Loading SSH keys…</div>
        ) : keys.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-6 text-center">
            <Icon name="key-round" className="mx-auto mb-2 text-muted-foreground" size="lg" />
            <p className="text-sm font-medium">No SSH keys registered</p>
            <p className="mt-1 text-sm text-muted-foreground">Add a public key to prepare this workspace for secure server access.</p>
          </div>
        ) : (
          <div className="grid gap-2">
            {keys.map((key) => (
              <article key={key.id} className="surface-raised grid gap-2 rounded-xl border border-border/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium">{key.name}</p>
                  <span className="text-xs text-muted-foreground">{new Date(key.createdAt).toLocaleDateString()}</span>
                </div>
                <p className="break-all font-mono text-xs text-muted-foreground">{key.fingerprint}</p>
                <div className="flex min-w-0 items-center gap-2">
                  <p className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{key.publicKey}</p>
                  <Button variant="ghost" size="icon-sm" aria-label="Copy public key" onClick={() => {
                    void navigator.clipboard.writeText(key.publicKey).then(() => notify.success("Public key copied.")).catch(() => notify.error("Clipboard access was blocked."))
                  }}>
                    <Icon name="copy" size="xs" />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${key.name}`} disabled={deletingId !== null} loading={deletingId === key.id} onClick={() => void remove(key)}>
                    <Icon name="trash-2" size="xs" />
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

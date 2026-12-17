"use client"

import * as React from "react"
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"

import { ResourceToolbar } from "./resource-ui"
import { apiFetch } from "@/lib/api-client"
import { formatDate, formatRelativeTime } from "@/lib/format"
import { errorMessage, notify, useConfirm } from "@/components/feedback"
import { DataTable, type DataTableColumn } from "@/components/data-table"
import { EmptyState } from "@/components/app-shell/empty-state"
import { Icon } from "@/components/shared/icon"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

const sshKeySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  publicKey: z.string(),
  fingerprint: z.string(),
  createdAt: z.string(),
})
const sshKeysSchema = z.array(sshKeySchema)
export type SshKey = z.infer<typeof sshKeySchema>

const sshKeyKeys = {
  all: ["infrastructure", "ssh-keys"] as const,
}

const sshKeysQuery = () =>
  queryOptions({
    queryKey: sshKeyKeys.all,
    queryFn: () => apiFetch("/v1/infrastructure/ssh-keys", { schema: sshKeysSchema, method: "GET" }),
  })

function useCreateSshKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string; publicKey: string }) =>
      apiFetch("/v1/infrastructure/ssh-keys", {
        schema: sshKeySchema,
        method: "POST",
        json: input,
      }),
    onSuccess: (created) => {
      queryClient.setQueryData<SshKey[]>(sshKeyKeys.all, (current) => (current ? [created, ...current] : [created]))
      void queryClient.invalidateQueries({ queryKey: sshKeyKeys.all })
    },
  })
}

function useDeleteSshKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/v1/infrastructure/ssh-keys/${encodeURIComponent(id)}`, {
        schema: z.unknown(),
        method: "DELETE",
      }),
    onSuccess: (_, id) => {
      queryClient.setQueryData<SshKey[]>(sshKeyKeys.all, (current) => current?.filter((item) => item.id !== id))
      void queryClient.invalidateQueries({ queryKey: sshKeyKeys.all })
    },
  })
}

/** Primary action in the page header: opens the add SSH key dialog. */
export function AddSshKeyButton({ variant = "default", label = "Add SSH key" }: { variant?: "default" | "outline"; label?: string }) {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        <Icon name="plus" />
        {label}
      </Button>
      <AddSshKeyDialog open={open} onOpenChange={setOpen} />
    </>
  )
}

function AddSshKeyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const create = useCreateSshKey()
  const [name, setName] = React.useState("")
  const [publicKey, setPublicKey] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)

  const reset = () => {
    setName("")
    setPublicKey("")
    setError(null)
  }

  const close = () => {
    onOpenChange(false)
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!name.trim()) return setError("Give this key a name so you recognise it later.")
    if (!publicKey.trim()) return setError("Paste an OpenSSH public key.")
    if (/PRIVATE KEY/i.test(publicKey)) return setError("This looks like a private key. Use your .pub file instead.")
    setError(null)
    try {
      await create.mutateAsync({ name: name.trim(), publicKey: publicKey.trim() })
      notify.success("SSH key added to workspace")
      close()
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={(visible) => { if (!visible) reset() }}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Add an SSH public key</DialogTitle>
            <DialogDescription>Authorise a public key for compute instances in this workspace.</DialogDescription>
          </DialogHeader>

          <div className="grid gap-1.5">
            <label htmlFor="ssh-key-name" className="text-sm font-medium">
              Key name
            </label>
            <Input
              id="ssh-key-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={64}
              placeholder="Work laptop"
              autoComplete="off"
              autoFocus
            />
          </div>

          <div className="grid gap-1.5">
            <label htmlFor="ssh-public-key" className="text-sm font-medium">
              OpenSSH public key
            </label>
            <textarea
              id="ssh-public-key"
              value={publicKey}
              onChange={(event) => setPublicKey(event.target.value)}
              rows={4}
              spellCheck={false}
              placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA..."
              className="surface-sunken min-h-28 w-full resize-y rounded-2xl px-3.5 py-2.5 font-mono text-xs outline-none placeholder:text-muted-foreground/60 focus-visible:ring-2 focus-visible:ring-ring/50"
            />
            <p className="text-xs text-muted-foreground">Paste the contents of your <code className="font-mono">.pub</code> file — never a private key.</p>
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim() || !publicKey.trim()}>
              Add key
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function keyType(publicKey: string): string {
  const first = publicKey.trim().split(/\s+/)[0] ?? ""
  if (first.includes("ed25519")) return "Ed25519"
  if (first.includes("rsa")) return "RSA"
  if (first.includes("ecdsa")) return "ECDSA"
  return first || "SSH"
}

export function InfrastructureSshKeysManager() {
  const { data, isPending, isFetching, error, refetch } = useQuery(sshKeysQuery())
  const [search, setSearch] = React.useState("")
  const filtered = data?.filter((key) =>
    [key.name, keyType(key.publicKey), key.fingerprint].some((value) => value.toLowerCase().includes(search.trim().toLowerCase()))
  )
  const remove = useDeleteSshKey()
  const confirm = useConfirm()

  const copyPublicKey = (key: SshKey) => {
    void navigator.clipboard.writeText(key.publicKey).then(
      () => notify.success(`Copied “${key.name}” public key`),
      () => notify.error(new Error("Your browser blocked copying."), { title: "Couldn't copy" }),
    )
  }

  const columns = React.useMemo<DataTableColumn<SshKey>[]>(
    () => [
      {
        id: "name",
        header: "Key",
        className: "max-w-0 w-full",
        skeleton: "w-44",
        cell: (key) => (
          <span className="grid min-w-0 gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <Icon name="key-round" size="xs" className="shrink-0 text-brand-ink" />
              <span className="truncate font-medium">{key.name}</span>
              <span className="shrink-0 rounded-full border border-border px-2 py-px font-mono text-[0.6875rem] text-muted-foreground">
                {keyType(key.publicKey)}
              </span>
            </span>
            <span className="truncate text-xs text-muted-foreground md:hidden">{key.fingerprint}</span>
            <span className="hidden truncate text-xs text-muted-foreground md:block">{key.publicKey}</span>
          </span>
        ),
      },
      {
        id: "fingerprint",
        header: "Fingerprint",
        className: "w-64",
        hideBelow: "md",
        skeleton: "w-48",
        cell: (key) => (
          <span className="block max-w-60 truncate font-mono text-xs text-muted-foreground" title={key.fingerprint}>
            {key.fingerprint}
          </span>
        ),
      },
      {
        id: "added",
        header: "Added",
        align: "end",
        className: "w-32",
        hideBelow: "sm",
        skeleton: "w-20",
        cell: (key) => (
          <time dateTime={key.createdAt} title={formatDate(key.createdAt.slice(0, 10))} className="whitespace-nowrap text-xs text-muted-foreground">
            {formatRelativeTime(key.createdAt)}
          </time>
        ),
      },
    ],
    [],
  )

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <ResourceToolbar label="Search SSH keys" placeholder="Search name, type or fingerprint" value={search} onChange={setSearch}>
        {filtered && <span className="text-sm text-muted-foreground">{filtered.length} {filtered.length === 1 ? "key" : "keys"}</span>}
      </ResourceToolbar>
      <DataTable
        caption="Infrastructure SSH keys"
        columns={columns}
        data={filtered}
        getRowId={(key) => key.id}
        rowLabel={(key) => key.name}
        isLoading={isPending}
        isFetching={isFetching}
        error={error}
        onRetry={() => refetch()}
        skeletonRows={3}
        rowActions={(key) => [
          {
            label: "Copy public key",
            icon: "copy",
            onSelect: () => copyPublicKey(key),
          },
          {
            label: "Copy fingerprint",
            icon: "fingerprint",
            onSelect: () => {
              void navigator.clipboard.writeText(key.fingerprint).then(
                () => notify.success("Fingerprint copied"),
                () => notify.error(new Error("Your browser blocked copying."), { title: "Couldn't copy" }),
              )
            },
          },
          {
            label: "Remove key",
            icon: "trash",
            destructive: true,
            separated: true,
            onSelect: () =>
              void confirm({
                title: `Remove “${key.name}”?`,
                description: "New instances won't include this key. Existing servers keep their authorised_keys until you edit them.",
                details: <span className="font-mono">{key.fingerprint}</span>,
                confirmLabel: "Remove key",
                tone: "destructive",
                action: async () => {
                  await remove.mutateAsync(key.id)
                  notify.success(`“${key.name}” removed`)
                },
              }),
          },
        ]}
        empty={data?.length ? <p className="p-8 text-center text-sm text-muted-foreground">No keys match your search.</p> : (
          <EmptyState
            variant="plain"
            size="compact"
            icon="key-round"
            title="No SSH keys registered."
            description="Add a public key to authorise secure access to servers in this workspace."
            actions={<AddSshKeyButton variant="outline" label="Add your first key" />}
          />
        )}
      />
    </div>
  )
}

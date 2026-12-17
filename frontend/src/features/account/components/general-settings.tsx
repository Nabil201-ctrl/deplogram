"use client"

import * as React from "react"
import Link from "next/link"
import { useController, useWatch } from "react-hook-form"
import { useQueryClient } from "@tanstack/react-query"
import { useTheme } from "next-themes"

import { cn } from "@/lib/utils"
import { formatDate, formatRelativeTime } from "@/lib/format"
import { runtimes } from "@/content/runtimes"
import {
  generalSettingsFormSchema,
  toGeneralSettingsForm,
  useAccountSettings,
  useUpdateAccountSettings,
  type AccountSettings,
} from "@/features/account/account"
import { sessionKeys, useSendOtp, useVerifyOtp, useViewer, type Viewer } from "@/features/auth/session"
import { planLabel, useCurrentWorkspace, workspaceDisplayName } from "@/features/workspace/workspace"
import { errorMessage, notify } from "@/components/feedback"
import { Form, FormRootError, UnsavedChangesGuard, useZodForm } from "@/components/forms"
import { ErrorState } from "@/components/app-shell/error-state"
import { PageSection } from "@/components/app-shell/page"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon, type IconName } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { SettingRow, SettingsTable, settingInputClass } from "@/components/shared/settings-table"
import { StatusDot } from "@/components/shared/status-dot"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"

function initials(value: string): string {
  return (
    value
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "?"
  )
}

const runtimeOptions = runtimes.map((runtime) => ({
  value: runtime.id,
  label: runtime.name,
  icon: runtime.icon,
}))

type ThemeValue = "system" | "dark" | "light"

function VerifyEmailDialog({
  open,
  onOpenChange,
  email,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  email: string
}) {
  const queryClient = useQueryClient()
  const sendOtp = useSendOtp()
  const verifyOtp = useVerifyOtp()
  const [code, setCode] = React.useState("")
  const [sent, setSent] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const close = () => {
    onOpenChange(false)
    window.setTimeout(() => {
      setCode("")
      setSent(false)
      setError(null)
    }, 200)
  }

  const sendCode = async () => {
    setError(null)
    try {
      await sendOtp.mutateAsync()
      setSent(true)
      notify.success("Verification code sent", { description: `Check ${email} for your code.` })
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  const verify = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    try {
      const result = await verifyOtp.mutateAsync(code.trim())
      if (!result.valid) {
        setError("That verification code isn't valid or has expired.")
        return
      }
      await queryClient.invalidateQueries({ queryKey: sessionKeys.viewer })
      notify.success("Email address verified")
      close()
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={verify} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Verify your email</DialogTitle>
            <DialogDescription>
              We&apos;ll send a verification code to <span className="font-mono text-foreground">{email}</span>.
            </DialogDescription>
          </DialogHeader>

          <div className="surface-sunken flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5">
            <span className="text-xs text-muted-foreground">
              {sent ? "Code sent — check your inbox and spam folder." : "Request a one-time code to confirm ownership."}
            </span>
            <Button type="button" variant="outline" size="xs" loading={sendOtp.isPending} onClick={() => void sendCode()}>
              {sent ? "Resend" : "Send code"}
            </Button>
          </div>

          <div className="grid gap-1.5">
            <label htmlFor="verify-email-code" className="text-sm font-medium">
              Verification code
            </label>
            <Input
              id="verify-email-code"
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
              placeholder="Enter 6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              className="font-mono tracking-[0.2em]"
              aria-invalid={Boolean(error)}
            />
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={verifyOtp.isPending} disabled={code.length < 4}>
              Verify email
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function IdentityHero({
  settings,
  viewer,
  onVerifyEmail,
}: {
  settings: AccountSettings
  viewer?: Viewer | null
  onVerifyEmail: () => void
}) {
  const displayName = viewer?.name || settings.name || settings.email
  const verified = viewer?.emailVerified ?? false

  return (
    <section className="relative overflow-hidden rounded-2xl border border-border/70 bg-card p-5 sm:p-6">
      <div aria-hidden className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-foreground/20 to-transparent" />
      <div className="flex flex-wrap items-center gap-4">
        <div className="surface-sunken flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border/70 text-base font-medium text-foreground">
          {viewer?.image ? (
            // eslint-disable-next-line @next/next/no-img-element -- avatar comes from OAuth/Git provider
            <img src={viewer.image} alt="" className="size-full object-cover" />
          ) : (
            initials(displayName)
          )}
        </div>

        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-lg font-medium tracking-tight">{displayName}</h2>
            {viewer?.role && (
              <span className="surface-sunken rounded-full px-2.5 py-0.5 font-mono text-[0.6875rem] capitalize text-muted-foreground">
                {viewer.role}
              </span>
            )}
            <span className="surface-sunken inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[0.6875rem] text-muted-foreground">
              <StatusDot tone={verified ? "success" : "progress"} size="sm" />
              <span>{verified ? "Email verified" : "Unverified"}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="truncate font-mono">{settings.email}</span>
            {viewer?.createdAt && (
              <>
                <span aria-hidden>·</span>
                <span title={formatDate(viewer.createdAt.slice(0, 10))}>Joined {formatRelativeTime(viewer.createdAt)}</span>
              </>
            )}
          </div>
        </div>

        {viewer && !verified && (
          <Button type="button" variant="outline" size="sm" onClick={onVerifyEmail}>
            <Icon name="mail" /> Verify email
          </Button>
        )}
      </div>
    </section>
  )
}

function DefaultRuntimePicker({
  control,
}: {
  control: ReturnType<typeof useZodForm<typeof generalSettingsFormSchema>>["control"]
}) {
  const { field } = useController({ control, name: "defaultRuntime" })
  const current = runtimeOptions.find((r) => r.value === field.value)

  return (
    <Select value={field.value} onValueChange={(next) => next && field.onChange(next)} disabled={field.disabled}>
      <SelectTrigger size="sm" className="w-full max-w-64" aria-label="Default runtime">
        <SelectValue>
          {current ? (
            <span className="flex items-center gap-2">
              <Icon name={current.icon} size="xs" className="text-muted-foreground" />
              <span>{current.label}</span>
            </span>
          ) : (
            "Pick a runtime"
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {runtimeOptions.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <Icon name={option.icon} size="xs" />
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function NameLengthCounter({ control }: { control: ReturnType<typeof useZodForm<typeof generalSettingsFormSchema>>["control"] }) {
  const value = useWatch({ control, name: "name" }) ?? ""
  return <span className="shrink-0 px-2 font-mono text-[0.6875rem] text-muted-foreground tabular-nums">{value.length}/64</span>
}

function GeneralSettingsForm({
  settings,
  viewer,
}: {
  settings: AccountSettings
  viewer?: Viewer | null
}) {
  const form = useZodForm(generalSettingsFormSchema, { defaultValues: toGeneralSettingsForm(settings) })
  const { register, control, formState } = form
  const update = useUpdateAccountSettings()
  const { data: workspace, isPending: workspacePending } = useCurrentWorkspace()
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = React.useState(false)
  const [verifyOpen, setVerifyOpen] = React.useState(false)

  React.useEffect(() => {
    setMounted(true)
  }, [])

  const onSubmit = async (values: ReturnType<typeof toGeneralSettingsForm>) => {
    const saved = await update.mutateAsync(values)
    form.reset(toGeneralSettingsForm(saved))
    notify.success("Account settings saved")
  }

  const currentTheme: ThemeValue = mounted && (theme === "dark" || theme === "light" || theme === "system") ? theme : "system"
  const workspaceLabel = workspaceDisplayName(workspace, viewer)

  return (
    <>
      <div className="grid gap-6">
        <IdentityHero settings={settings} viewer={viewer} onVerifyEmail={() => setVerifyOpen(true)} />

        <Form form={form} onSubmit={onSubmit} className="gap-6">
          <PageSection title="Profile" description="Your identity across projects, commits, and activity logs.">
            <div className="rounded-2xl border border-border/70 bg-card p-1.5">
              <SettingsTable>
                <SettingRow
                  label="Display name"
                  htmlFor="account-name"
                  error={formState.errors.name?.message}
                  aside={<NameLengthCounter control={control} />}
                >
                  <input
                    id="account-name"
                    {...register("name")}
                    aria-invalid={Boolean(formState.errors.name)}
                    autoComplete="name"
                    maxLength={64}
                    placeholder="Your name"
                    className={cn(settingInputClass, "font-sans text-sm")}
                  />
                </SettingRow>

                <SettingRow
                  label="Email"
                  aside={
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      <CopyButton value={settings.email} label="" />
                    </span>
                  }
                >
                  <span className="flex min-w-0 items-center gap-2 px-2 text-sm">
                    <span className="truncate font-mono text-[0.8125rem] text-muted-foreground">{settings.email}</span>
                  </span>
                </SettingRow>

                {viewer?.id && (
                  <SettingRow label="Account ID" aside={<CopyButton value={viewer.id} />}>
                    <span className="truncate px-2 font-mono text-[0.8125rem] text-muted-foreground">{viewer.id}</span>
                  </SettingRow>
                )}
              </SettingsTable>
            </div>
          </PageSection>

          <PageSection title="Preferences" description="Defaults for new deployments and interface appearance.">
            <div className="rounded-2xl border border-border/70 bg-card p-1.5">
              <SettingsTable>
                <SettingRow
                  label="Default runtime"
                  error={formState.errors.defaultRuntime?.message}
                >
                  <DefaultRuntimePicker control={control} />
                </SettingRow>

                <SettingRow label="Appearance">
                  <div className="flex flex-wrap items-center gap-3 px-1">
                    <Segmented<ThemeValue>
                      label="Theme"
                      size="sm"
                      value={currentTheme}
                      onChange={(next) => setTheme(next)}
                      options={[
                        { value: "system", label: "System" },
                        { value: "dark", label: "Dark" },
                        { value: "light", label: "Light" },
                      ]}
                    />
                    <span className="text-xs text-muted-foreground">Stored on this browser.</span>
                  </div>
                </SettingRow>
              </SettingsTable>
            </div>
          </PageSection>

          {formState.isDirty && (
            <div className="surface-sunken sticky bottom-3 z-10 grid animate-in gap-2 rounded-2xl border border-border/60 px-4 py-3 duration-300 fade-in slide-in-from-bottom-2">
              <FormRootError />
              <div className="flex flex-wrap items-center gap-3">
                <p className="min-w-0 flex-1 text-sm text-muted-foreground">You have unsaved profile changes.</p>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => form.reset(toGeneralSettingsForm(settings))}
                  disabled={formState.isSubmitting}
                >
                  Discard
                </Button>
                <Button type="submit" loading={formState.isSubmitting}>
                  Save changes
                </Button>
              </div>
            </div>
          )}
          <UnsavedChangesGuard when={formState.isDirty && !formState.isSubmitting} />
        </Form>

        <PageSection
          title="Workspace & plan"
          description="Your active billing scope and resource limits."
          actions={
            <Link href="/dashboard/usage" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Usage &amp; limits <Icon name="arrow-up-right" size="xs" />
            </Link>
          }
        >
          {workspacePending ? (
            <Skeleton className="h-28 rounded-2xl" />
          ) : workspace ? (
            <div className="rounded-2xl border border-border/70 bg-card p-1.5">
              <SettingsTable>
                <SettingRow label="Workspace">
                  <span className="flex min-w-0 items-center gap-2 px-2 text-sm">
                    <span className="truncate font-medium">{workspaceLabel}</span>
                    <span className="surface-sunken rounded-full px-2 py-px text-[0.6875rem] capitalize text-muted-foreground">
                      {workspace.kind}
                    </span>
                  </span>
                </SettingRow>
                <SettingRow label="Workspace ID" aside={<CopyButton value={workspace.id} />}>
                  <span className="truncate px-2 font-mono text-[0.8125rem] text-muted-foreground">{workspace.id}</span>
                </SettingRow>
                <SettingRow label="Plan">
                  <span className="flex items-center gap-2 px-2 text-sm">
                    <span className="rounded-full border border-brand/40 bg-brand/10 px-2.5 py-px text-xs font-medium text-brand-ink">
                      {planLabel[workspace.plan] ?? workspace.plan}
                    </span>
                  </span>
                </SettingRow>
              </SettingsTable>
            </div>
          ) : null}
        </PageSection>

        <PageSection title="Related settings">
          <div className="grid gap-2.5 rounded-2xl border border-border/70 bg-card p-2.5 sm:grid-cols-2">
            {(
              [
                {
                  href: "/dashboard/settings/security",
                  icon: "shield",
                  title: "Password & two-factor",
                  description: "Change password, manage authenticator 2FA, and review active sessions.",
                },
                {
                  href: "/dashboard/settings/notifications",
                  icon: "bell",
                  title: "Email notifications",
                  description: "Choose which deploy, usage, and security alerts land in your inbox.",
                },
                {
                  href: "/dashboard/settings/git",
                  icon: "github",
                  title: "Git connections",
                  description: "Connect your GitHub account, manage installations, and sync repositories.",
                },
                {
                  href: "/dashboard/infrastructure/ssh-keys",
                  icon: "key-round",
                  title: "Infrastructure SSH keys",
                  description: "Authorise workspace public keys for compute instances and migrations.",
                },
              ] satisfies { href: string; icon: IconName; title: string; description: string }[]
            ).map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="surface-raised group flex items-start gap-3 rounded-xl p-3.5 transition-colors outline-none hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <span className="surface-band flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground group-hover:text-foreground">
                  <Icon name={item.icon} size="sm" />
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <span className="flex items-center gap-1 text-sm font-medium text-foreground">
                    {item.title}
                    <Icon name="chevron-right" size="xs" className="ml-auto text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </span>
                  <span className="text-xs text-pretty text-muted-foreground">{item.description}</span>
                </div>
              </Link>
            ))}
          </div>
        </PageSection>
      </div>

      <VerifyEmailDialog open={verifyOpen} onOpenChange={setVerifyOpen} email={settings.email} />
    </>
  )
}

/** Account settings → General: identity, profile, preferences, and workspace overview. */
export function GeneralSettings() {
  const { data, isPending, isError, refetch, isRefetching } = useAccountSettings()
  const viewer = useViewer()

  if (isPending) {
    return (
      <div className="grid gap-6" aria-busy="true">
        <Skeleton className="h-24 rounded-2xl" />
        <Skeleton className="h-44 rounded-2xl" />
        <Skeleton className="h-36 rounded-2xl" />
      </div>
    )
  }
  if (isError) return <ErrorState title="Settings didn't load." onRetry={() => refetch()} retrying={isRefetching} />
  return <GeneralSettingsForm settings={data} viewer={viewer.data} />
}

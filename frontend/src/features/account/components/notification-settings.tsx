"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { notificationEvents, useNotificationSettings, useUpdateNotifications, type NotificationEvent } from "@/features/account/notifications"
import { notify } from "@/components/feedback"
import { CopyButton } from "@/components/shared/copy-button"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { SettingRow, SettingsTable } from "@/components/shared/settings-table"
import { StatusDot } from "@/components/shared/status-dot"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ErrorState } from "@/components/app-shell/error-state"
import { PageSection } from "@/components/app-shell/page"

const groups = [...new Set(notificationEvents.map((e) => e.group))]

/** Settings › Notifications: delivery address, weekly summary, and per-event toggles. Saves immediately. */
export function NotificationSettings() {
  const { data, isPending, isError, refetch } = useNotificationSettings()
  const update = useUpdateNotifications()

  const save = (change: Parameters<typeof update.mutate>[0]) =>
    update.mutate(change, { onError: (error) => notify.error(error, { title: "Couldn't save that change" }) })

  if (isPending) {
    return (
      <div className="grid gap-6" aria-busy="true">
        <Skeleton className="h-28 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    )
  }
  if (isError) return <ErrorState title="Notification settings didn't load." onRetry={() => refetch()} />

  return (
    <div className="grid gap-6">
      <div className="rounded-2xl border border-border/70 bg-card p-1.5">
        <SettingsTable>
          <SettingRow
            label="Send to"
            aside={
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                {update.isPending && (
                  <span className="inline-flex items-center gap-1.5 px-2 text-xs text-muted-foreground">
                    <StatusDot tone="progress" motion="progress" size="sm" /> Saving
                  </span>
                )}
                <CopyButton value={data.email} label="" />
              </span>
            }
          >
            <span className="flex min-w-0 items-center gap-2 px-2 text-sm">
              <span className="truncate font-mono text-[0.8125rem]">{data.email}</span>
              <span className="hidden text-xs text-muted-foreground sm:inline">— sign-in email</span>
            </span>
          </SettingRow>
          <SettingRow label="Weekly summary">
            <div className="flex flex-wrap items-center gap-3 px-1">
              <Segmented
                label="Weekly summary"
                size="sm"
                value={data.digest}
                onChange={(digest) => save({ digest })}
                options={[
                  { value: "weekly", label: "Mondays" },
                  { value: "off", label: "Off" },
                ]}
              />
              <span className="text-xs text-muted-foreground">Deploys, usage, and highlights in one email.</span>
            </div>
          </SettingRow>
        </SettingsTable>
      </div>

      {groups.map((group) => {
        const items = notificationEvents.filter((e) => e.group === group)
        const enabledCount = items.filter((e) => ("locked" in e && e.locked) || (data.events[e.id] ?? false)).length
        return (
          <PageSection
            key={group}
            title={group}
            actions={
              <span className="surface-sunken rounded-full px-2.5 py-0.5 font-mono text-[0.6875rem] text-muted-foreground tabular-nums">
                {enabledCount}/{items.length} on
              </span>
            }
          >
            <div className="rounded-2xl border border-border/70 bg-card p-1.5">
              <ul className="surface-raised divide-y divide-border/50 overflow-hidden rounded-xl">
                {items.map((event) => (
                  <EventRow
                    key={event.id}
                    event={event}
                    on={data.events[event.id] ?? false}
                    onChange={(on) => save({ events: { [event.id]: on } })}
                  />
                ))}
              </ul>
            </div>
          </PageSection>
        )
      })}
    </div>
  )
}

function EventRow({ event, on, onChange }: { event: (typeof notificationEvents)[number]; on: boolean; onChange: (on: boolean) => void }) {
  const id = `notify-${event.id satisfies NotificationEvent}`
  const locked = "locked" in event && event.locked
  return (
    <li className="flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-foreground/[0.02]">
      <label htmlFor={id} className={cn("grid min-w-0 flex-1 gap-0.5", !locked && "cursor-pointer")}>
        <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span>{event.label}</span>
          {locked && (
            <span className="surface-sunken inline-flex items-center gap-1 rounded-full px-2 py-px text-[0.6875rem] font-normal text-muted-foreground">
              <Icon name="lock" size="xs" /> Always on
            </span>
          )}
        </span>
        <span className="text-xs text-pretty text-muted-foreground">{event.description}</span>
      </label>
      <Switch id={id} checked={locked || on} disabled={locked} onCheckedChange={onChange} />
    </li>
  )
}

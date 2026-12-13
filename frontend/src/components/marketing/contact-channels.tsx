import type { contactChannels } from "@/content/contact"
import { Icon } from "@/components/shared/icon"
import { StaggerGroup, StaggerItem } from "@/components/shared/motion/stagger"

export function ContactChannels({ channels }: { channels: typeof contactChannels }) {
  return (
    <StaggerGroup as="ul" className="grid content-start gap-px border bg-border">
      {channels.map((channel) => (
        <StaggerItem as="li" key={channel.email}>
          <a
            href={`mailto:${channel.email}`}
            className="group flex gap-3 bg-background p-4 transition-colors hover:bg-card"
          >
            <span className="flex size-6 shrink-0 items-center justify-center bg-dot-grid text-brand-ink">
              <Icon name={channel.icon} size="md" />
            </span>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="font-heading font-medium">{channel.title}</span>
              <span className="text-sm text-muted-foreground">{channel.description}</span>
              <span className="break-all font-mono text-sm text-foreground group-hover:text-brand-ink">{channel.email}</span>
            </span>
          </a>
        </StaggerItem>
      ))}
    </StaggerGroup>
  )
}

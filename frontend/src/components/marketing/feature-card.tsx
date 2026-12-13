import type { FeatureItem } from "@/content/types"
import { Icon } from "@/components/shared/icon"
import { InlineText } from "./inline-text"

export function FeatureCard({ item }: { item: FeatureItem }) {
  return (
    <div className="flex h-full flex-col gap-3 bg-background p-6 sm:p-8">
      <Icon name={item.icon} className="mb-4 size-7 text-brand-ink" />
      <h3 className="font-heading text-xl tracking-tight">{item.title}</h3>
      <p className="text-pretty text-muted-foreground"><InlineText text={item.description} /></p>
    </div>
  )
}

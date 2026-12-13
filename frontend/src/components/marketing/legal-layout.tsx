import { ReadingLayout } from "./reading-layout"
import { formatDate } from "@/lib/format"
import type { LegalDocument } from "@/content/legal"
import { PageHeader } from "@/components/marketing/page-header"

/** Shared layout for long-form legal pages: header, sticky contents, prose. */
export function LegalLayout({ document }: { document: LegalDocument }) {
  return (
    <>
      <PageHeader eyebrow="Legal" title={document.title} description={document.description}>
        <p className="text-sm text-muted-foreground">
          Last updated <time dateTime={document.updated}>{formatDate(document.updated)}</time>
        </p>
      </PageHeader>
      <ReadingLayout blocks={document.blocks} />
    </>
  )
}

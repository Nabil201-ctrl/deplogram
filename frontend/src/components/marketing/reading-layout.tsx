import type { ContentBlock } from "@/content/types"
import { Container } from "@/components/shared/container"
import { ContentBlocks, getHeadings, Prose } from "./prose"
import { TableOfContents } from "./table-of-contents"

export function ReadingLayout({ blocks }: { blocks: readonly ContentBlock[] }) {
  return (
    <Container className="relative">
      <div className="grid items-start border-x border-border/70 lg:grid-cols-[1fr_2fr]">
        <TableOfContents headings={getHeadings(blocks)} />
        <Prose className="min-w-0 border-t border-border/70 px-5 py-10 [overflow-wrap:anywhere] sm:px-10 lg:border-t-0 lg:border-l lg:p-14">
          <ContentBlocks blocks={blocks} />
        </Prose>
      </div>
    </Container>
  )
}

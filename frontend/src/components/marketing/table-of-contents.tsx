type Heading = { id: string; text: string }

export function TableOfContents({ headings }: { headings: readonly Heading[] }) {
  if (!headings.length) return <div />
  return (
    <nav aria-label="On this page" className="max-h-[70svh] overflow-auto px-5 py-8 sm:px-10 lg:sticky lg:top-16 lg:py-14">
      <p className="mb-5 font-heading text-xl tracking-tight">On this page</p>
      <ol className="divide-y border-y">
        {headings.map((heading, i) => (
          <li key={heading.id}>
            <a href={`#${heading.id}`} className="flex items-baseline gap-4 py-3 text-sm text-muted-foreground hover:text-foreground">
              <span aria-hidden="true" className="font-mono text-xs text-brand-ink">{String(i + 1).padStart(2, "0")}</span>
              {heading.text}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  )
}

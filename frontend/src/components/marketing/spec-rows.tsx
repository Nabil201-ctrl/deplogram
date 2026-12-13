export function SpecRows({ rows }: { rows: readonly { name: string; description: string }[] }) {
  return (
    <dl className="divide-y">
      {rows.map(row => (
        <div key={row.name} className="grid gap-2 p-6 sm:grid-cols-[2fr_3fr] sm:gap-6 sm:px-9">
          <dt className="font-heading text-lg tracking-tight">{row.name}</dt>
          <dd className="text-pretty text-muted-foreground">{row.description}</dd>
        </div>
      ))}
    </dl>
  )
}

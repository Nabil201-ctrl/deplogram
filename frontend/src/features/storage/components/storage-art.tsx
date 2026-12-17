import { cn } from "@/lib/utils"
import styles from "./storage-art.module.css"

/** Three floating shelves with a pixel upload arrow on the top face. */
export function StorageStack({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 152 96" fill="none" className={cn("text-brand-ink", className)}>
      <g stroke="currentColor" strokeOpacity=".23" strokeDasharray="2 4">
        <path d="m2 30 74 37 74-37M2 67l74-37 74 37" />
        <path d="M35 6v80M117 6v80" />
      </g>
      {[2, 1, 0].map((level) => (
        <g key={level} transform={`translate(0 ${level * 14})`}>
          <g className={level === 0 ? styles.lift : undefined}>
            <path d="M35 31 76 10l41 21v9L76 61 35 40Z" fill="var(--card)" />
            <path d="m35 31 41 21 41-21v9L76 61 35 40Z" fill="currentColor" opacity={level ? ".1" : ".65"} />
            <path d="m35 31 41 21v9L35 40Z" fill="currentColor" opacity=".18" />
            <path d="M35 31 76 10l41 21v9L76 61 35 40ZM35 31l41 21 41-21M76 52v9" stroke="currentColor" strokeOpacity={level ? ".55" : "1"} strokeLinejoin="round" />
            {level === 0 && (
              <g transform="matrix(1 .5 -1 .5 76 16)">
                <path d="M0 0h30v30H0Z" fill="currentColor" opacity=".12" />
                <path d="M13 4h4v4h4v4h4v4h-4v-4h-4v14h-4V12H9v4H5v-4h4V8h4Z" fill="currentColor" />
              </g>
            )}
          </g>
        </g>
      ))}
      <g fill="currentColor" className={styles.signal}>
        <path d="M19 36h4v4h-4zm109 15h4v4h-4zM58 8h3v3h-3zM97 80h3v3h-3z" />
      </g>
    </svg>
  )
}

export function FolderMark() {
  return (
    <svg aria-hidden viewBox="0 0 40 34" fill="none" className="w-9 text-brand-ink">
      <path d="M2 28V6a4 4 0 0 1 4-4h9l5 5h14a4 4 0 0 1 4 4v17Z" fill="currentColor" opacity=".65" />
      <rect x="6" y="8" width="28" height="16" rx="2" fill="var(--card)" />
      <rect x="2" y="11" width="36" height="21" rx="4" fill="currentColor" />
      <path d="M25 22h3v3h-3zm4-4h3v3h-3zm0 8h3v3h-3z" fill="var(--card)" opacity=".72" />
    </svg>
  )
}

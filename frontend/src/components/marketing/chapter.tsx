import type { ReactNode } from "react"
import { Container } from "@/components/shared/container"
import { AccentText } from "@/components/shared/accent-text"
import { Icon } from "@/components/shared/icon"
import type { IconName } from "@/content/types"
import styles from "./chapter.module.css"
import { NodeGraph } from "@/components/shared/node-graph"

type ChapterProps = {
  id?: string
  label: string
  title: string
  description?: string
  children: ReactNode
  wide?: boolean
  aside?: ReactNode
}

export function Chapter({ id, label, title, description, children, wide, aside }: ChapterProps) {
  return (
    <section id={id} className={styles.chapter}>
      <Container>
        <div className={wide ? styles.wide : styles.split}>
          <header className={styles.intro}>
            <div>
              <p className={styles.label}>{label}</p>
              <h2><AccentText text={title} /></h2>
            </div>
            {description && <p className={styles.summary}>{description}</p>}
            {aside}
          </header>
          <div className={styles.body}>{children}</div>
        </div>
      </Container>
    </section>
  )
}

type Row = { title: string; description: string; icon?: IconName; meta?: string }

export function PipelineArt() {
  return (
    <div aria-hidden="true" className={styles.pipeline}>
      <NodeGraph layout="pipeline" state="live" flow className="w-full" />
    </div>
  )
}

export function GuideRows({ items }: { items: readonly Row[] }) {
  return (
    <ol className={styles.rows}>
      {items.map(({ title, description, icon, meta }, i) => (
        <li key={title}>
          <span className={styles.mark} aria-hidden="true">
            {icon ? <Icon name={icon} size="md" /> : String(i + 1).padStart(2, "0")}
          </span>
          <div className="min-w-0">
            <h3>{title}</h3>
            <p>{description}</p>
          </div>
          {meta && <code>{meta}</code>}
        </li>
      ))}
    </ol>
  )
}

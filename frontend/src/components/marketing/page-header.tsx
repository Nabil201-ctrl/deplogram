import type { ReactNode } from "react"
import { SimpleHero } from "./simple-hero"

type PageHeaderProps = {
  eyebrow: "Legal" | "Contact"
  title: string
  description?: string
  children?: ReactNode
}

const symbols = { Legal: "legal", Contact: "contact" } as const

export function PageHeader(props: PageHeaderProps) {
  return <SimpleHero {...props} symbol={symbols[props.eyebrow]} />
}

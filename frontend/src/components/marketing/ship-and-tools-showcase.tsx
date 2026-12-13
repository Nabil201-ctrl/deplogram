import Link from "next/link"

import { AccentText } from "@/components/shared/accent-text"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { homeCopy } from "@/content/home"
import styles from "./workspace.module.css"
import { PixelSymbol } from "./pixel-symbol"

export function SuiteShowcase() {
  const { title, items } = homeCopy.suite
  return (
    <section id="galley" aria-labelledby="workspace-title" className="relative scroll-mt-14">
      <Container>
        <h2 id="workspace-title" className={styles.title}><AccentText text={title} /></h2>
        <div className={styles.tools}>
          {items.map(item => (
            <Link key={item.id} href={item.href}>
              <PixelSymbol id={item.id} />
              <div className={styles.copy}>
                <h3>{item.title} <Icon name="arrow-up-right" /></h3>
                <p>{item.description}</p>
              </div>
            </Link>
          ))}
        </div>
      </Container>
    </section>
  )
}

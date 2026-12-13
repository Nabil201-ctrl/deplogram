import Link from "next/link"

import type { FaqItem } from "@/content/faq"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { AccentText } from "@/components/shared/accent-text"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import styles from "./workspace.module.css"

type FaqProps = {
  title: string
  items: readonly FaqItem[]
}

export function Faq({ title, items }: FaqProps) {
  return (
    <section id="faq" aria-labelledby="faq-title" className="relative scroll-mt-14">
      <Container>
        <div className={styles.faq}>
          <div className={styles.intro}>
            <h2 id="faq-title" className={styles.title}><AccentText text={title} /></h2>
            <Link href="/contact?topic=support" className="inline-flex min-h-11 items-center gap-2 text-sm hover:text-brand-ink">
              Contact support <Icon name="arrow-right" />
            </Link>
          </div>
          <Accordion className={styles.questions}>
            {items.map(item => (
              <AccordionItem key={item.question} value={item.question}>
                <AccordionTrigger className={styles.trigger}>
                  {item.question}
                  <span aria-hidden="true" className={styles.toggle} />
                </AccordionTrigger>
                <AccordionContent className={styles.answer}>{item.answer}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </div>
      </Container>
    </section>
  )
}

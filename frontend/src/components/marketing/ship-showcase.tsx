"use client"

import { useState } from "react"
import Link from "next/link"

import { AccentText } from "@/components/shared/accent-text"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { NodeGraph } from "@/components/shared/node-graph"
import { buttonVariants } from "@/components/ui/button"
import { homeCopy } from "@/content/home"
import { DeploymentWave } from "./deployment-wave"
import styles from "./ship-showcase.module.css"

const { title, workflows, deepDives } = homeCopy.ship

export function ShipShowcase() {
  const [selected, setSelected] = useState(0)
  const workflow = workflows[selected]

  return (
    <section id="workflows" aria-labelledby="workflow-title" className="relative scroll-mt-14 pb-20">
      <Container>
        <div className={styles.layout}>
          <h2 id="workflow-title" className={styles.title}><AccentText text={title} /></h2>
          <div className={styles.diagram} role="group" aria-label="Choose a deployment method">
            <DeploymentWave />
            <div className={styles.routes}>
              <svg aria-hidden="true" className="absolute inset-0 w-full" viewBox="0 0 600 300" fill="none">
                {workflows.map(({ name }, index) => {
                  const y = 50 + index * 100
                  const path = `M140 ${y}H220C317 ${y} 283 150 380 150H465`
                  return (
                    <g key={name}>
                      <path d={path} stroke="currentColor" strokeOpacity=".18" strokeWidth="1.5" />
                      {index === selected && (
                        <>
                          <path d={path} stroke="var(--brand)" strokeOpacity=".55" strokeWidth="2" />
                          <path d={path} pathLength="100" className={styles.pixels} />
                        </>
                      )}
                    </g>
                  )
                })}
              </svg>
              {workflows.map(({ name, icon }, index) => (
                <button
                  key={name}
                  type="button"
                  className={styles.source}
                  style={{ top: `${(index + .5) * 100 / workflows.length}%` }}
                  aria-pressed={selected === index}
                  aria-controls="workflow-detail"
                  onClick={() => setSelected(index)}
                >
                  <Icon name={icon} size="md" /> {name}
                </button>
              ))}
              <div className={styles.destination} aria-hidden="true">
                <NodeGraph layout="mark" size="mark" state="live" className="size-1/2" />
              </div>
            </div>
          </div>
          <div id="workflow-detail" aria-live="polite" aria-atomic="true" className={styles.detail}>
            <p>{workflow.description}</p>
            <Link href={workflow.href} className={buttonVariants({ variant: "secondary", size: "lg" })}>
              {workflow.action} <Icon name="arrow-right" />
            </Link>
          </div>
        </div>
        <div className={styles.links}>
          {deepDives.map(({ title, description, href, icon }) => (
            <Link key={title} href={href}>
              <Icon name={icon} size="md" className="text-brand-ink" />
              <div>
                <h3 className="font-heading text-lg tracking-tight">{title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{description}</p>
              </div>
              <Icon name="arrow-up-right" className="ml-auto" />
            </Link>
          ))}
        </div>
      </Container>
    </section>
  )
}

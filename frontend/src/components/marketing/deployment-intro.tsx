import Image from "next/image"
import Link from "next/link"

import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { buttonVariants } from "@/components/ui/button"
import { homeCopy } from "@/content/home"
import { runtimes } from "@/content/runtimes"
import { DeploymentWave } from "./deployment-wave"
import { JoinSpace } from "./join-space"
import styles from "./deployment-intro.module.css"

// The link centers and signal paths share a 600 by 400 coordinate system.
const nodes = ["python", "go", "nextjs", "node", "docker"].map((id, i) => ({
  runtime: runtimes.find(runtime => runtime.id === id)!,
  x: 56 + i * 80,
  y: 58 + Math.abs(i - 2) ** 2 * 17,
}))

export function DeploymentIntro() {
  const { title, description } = homeCopy.intro
  const [lead, accent] = title.split("*")
  return (
    <section aria-labelledby="deployment-title" className="border-y border-border/60">
      <Container>
        <div className={styles.layout}>
          <div className={styles.copy}>
            <h2 id="deployment-title" className="font-heading">
              {lead}<span className="text-brand-ink">{accent}</span>
            </h2>
            <p className="mt-5 max-w-sm text-base leading-relaxed text-muted-foreground lg:text-lg">{description}</p>
            <Link href="/deploy" className={buttonVariants({ variant: "secondary", size: "lg", className: "mt-5" })}>
              Explore Deploy <Icon name="arrow-right" />
            </Link>
          </div>
          <div className={styles.art}>
            <div className={styles.scene}>
              <DeploymentWave />
              <svg aria-hidden="true" viewBox="0 0 600 400" className="absolute inset-0 w-full" fill="none">
                {nodes.map(({ runtime, x, y }, i) => {
                  const path = `M${x} ${y} C${x} ${y + 85}, ${216 + (x - 216) * .28} 164, 216 245`
                  return (
                    <g key={runtime.id}>
                      <path d={path} stroke="currentColor" opacity=".35" strokeWidth="2" strokeDasharray="1 6" strokeLinecap="round" />
                      <path d={path} pathLength="100" className={styles.packet} style={{ animationDelay: `${-.65 * i}s` }} />
                    </g>
                  )
                })}
              </svg>
              {nodes.map(({ runtime, x, y }) => (
                <Link key={runtime.id} href={`/runtimes#${runtime.id}`} aria-label={`Deploy with ${runtime.name}`}
                  className={styles.node} style={{ left: `${x / 6}%`, top: `${y / 4}%` }}>
                  <Icon name={runtime.icon} className="size-[52%]" />
                </Link>
              ))}
              <Image src="/brand/deplogram-mascot.png" alt="" width={448} height={475} unoptimized className={styles.mascot} />
              <div className={styles.action}>
                <JoinSpace variant="inverted" className="group h-11 gap-2 px-4 text-sm sm:px-6" />
              </div>
            </div>
          </div>
        </div>
      </Container>
    </section>
  )
}

import Link from "next/link"

import { AccentText } from "@/components/shared/accent-text"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { homeCopy } from "@/content/home"
import styles from "./bento-showcase.module.css"

function RuntimeScan() {
  return (
    <>
      <svg viewBox="0 0 480 220" fill="none">
        {[-1, 1].map(side => (
          <g key={side} transform={`translate(${240 + side * 81} 94) rotate(${side * 13})`} opacity=".55">
            <rect x="-44" y="-53" width="88" height="110" rx="9" className={styles.surface} />
            <path d="M-29 -30h35m-35 12h58m-58 12h48m-48 12h33m-33 12h53" stroke="currentColor" opacity=".23" strokeWidth="4" />
          </g>
        ))}
        <path className={styles.surface} d="M193 22H269L298 51V154Q298 164 288 164H193Q182 164 182 154V33Q182 22 193 22Z" />
        <path d="M269 22V43Q269 51 277 51H298" stroke="currentColor" opacity=".25" />
        <text x="240" y="76" textAnchor="middle" fill="currentColor" fontSize="13">package.json</text>
        <path d="M199 95h19m6 0h51m-68 12h32m6 0h18m-56 12h15m6 0h52m-81 12h23" stroke="currentColor" opacity=".25" strokeWidth="4" />
        <g className={styles.scan}>
          <path d="M160 95H320" stroke="var(--brand)" />
          <path d="M160 95H320" stroke="var(--brand)" opacity=".09" strokeWidth="12" />
          <path d="M157 92h6v6h-6zM317 92h6v6h-6z" fill="var(--brand)" />
        </g>
      </svg>
      <span className={styles.caption}><Icon name="nodejs" className="text-brand-ink" /> Node.js</span>
    </>
  )
}

function BuildLayers() {
  return (
    <svg viewBox="0 0 480 220" fill="none">
      {[-1, 1].map(side => (
        <g key={side} transform={`translate(240 0) scale(${side} 1)`}>
          {[0, 1, 2].map(i => {
            const path = `M240 ${65 + i * 45}H175L131 ${95 + i * 14}H65`
            return (
              <g key={i}>
                <path d={path} stroke="currentColor" opacity=".14" />
                <path d={path} className={styles.signal} pathLength="100" style={{ animationDelay: `${-i * .8}s` }} />
              </g>
            )
          })}
        </g>
      ))}
      {[2, 1, 0].map(i => (
        <g key={i} transform={`translate(240 ${68 + i * 39})`}>
          <g className={styles.layer} style={{ animationDelay: `${-i * .38}s` }}>
            <path d="M-89 0V10Q-89 14 -82 17L-9 53Q0 58 9 53L82 17Q89 14 89 10V0" className={styles.surface} />
            <path d="M-83 -5L-9 -42Q0 -46 9 -42L83 -5Q95 1 83 7L9 44Q0 48 -9 44L-83 7Q-95 1 -83 -5Z" className={styles.surface} />
            {i === 0 && <path d="M-15 -8L-32 0L-15 8M15 -8L32 0L15 8M8 -13L-8 13" stroke="var(--brand)" strokeWidth="4" />}
            <path d="M52 27l22 -11" stroke="var(--brand)" strokeWidth="3" strokeDasharray="4 3" />
          </g>
        </g>
      ))}
    </svg>
  )
}

function SecureRoute() {
  return (
    <>
      <svg viewBox="0 0 480 220" fill="none">
        {[58, 89, 120, 151].map((r, i) => (
          <g key={r}>
            <circle cx="240" cy="96" r={r} stroke="currentColor" opacity=".12" />
            <g className={styles.orbit} style={{ animationDelay: `${-i * 4.2}s`, animationDirection: i % 2 ? "reverse" : "normal" }}>
              <circle cx="240" cy="96" r={r} stroke="var(--brand)" strokeDasharray="28 1000" opacity=".55" />
              <rect x={236 + r} y="92" width="8" height="8" fill="var(--brand)" />
            </g>
          </g>
        ))}
        <circle cx="240" cy="96" r="40" className={styles.surface} />
      </svg>
      <Icon name="lock" className="absolute top-[43.64%] left-1/2 size-6 sm:size-8 -translate-1/2 text-brand-ink" />
      <span className={styles.caption}>https://app.deplogram.app</span>
    </>
  )
}

function TrafficWave() {
  return (
    <svg viewBox="0 0 480 220" fill="none">
      {Array.from({ length: 59 }, (_, i) => {
        const x = i * 8 + 8
        const amplitude = Math.sin(Math.PI * i / 58)
        const height = 8 * Math.round(1 + amplitude * (6 + 3 * Math.sin(i * .34) + 2 * Math.cos(i * .8)))
        return (
          <path key={i} d={`M${x} ${110 - height}v${height * 2}`} stroke="currentColor" strokeWidth="5" strokeDasharray="5 3"
            className={styles.bar} style={{ animationDelay: `${-i * .12}s` }} />
        )
      })}
      <path d="M0 110H156L176 90L197 131L229 38L259 175L282 91L300 110H480" stroke="var(--brand)" strokeWidth="2" />
    </svg>
  )
}

const illustrations = { detect: RuntimeScan, pipeline: BuildLayers, routing: SecureRoute, telemetry: TrafficWave }

export function BentoShowcase() {
  const { title, cards } = homeCopy.bento
  return (
    <section id="platform" aria-labelledby="platform-title" className="relative pb-16 sm:pb-20">
      <Container>
        <h2 id="platform-title" className={styles.title}><AccentText text={title} /></h2>
        <div className={styles.grid}>
          {(Object.keys(cards) as Array<keyof typeof cards>).map(key => {
            const card = cards[key]
            const Illustration = illustrations[key]
            return (
              <Link key={key} href={card.href} className={styles.panel}>
                <div className={styles.copy}>
                  <h3>{card.title}<Icon name="arrow-up-right" /></h3>
                  <p>{card.description}</p>
                </div>
                <div className={styles.art} aria-hidden="true"><Illustration /></div>
              </Link>
            )
          })}
        </div>
      </Container>
    </section>
  )
}

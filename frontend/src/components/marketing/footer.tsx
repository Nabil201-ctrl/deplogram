import Link from "next/link"

import { DeploymentGrid } from "@/components/marketing/deployment-grid"
import { Container } from "@/components/shared/container"
import { Logo } from "@/components/shared/logo"
import { footerNav } from "@/content/nav"
import { siteConfig } from "@/lib/site"
import styles from "./footer.module.css"

function EmberWordmark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 1200 260" className={styles.wordmark}>
      <defs>
        <clipPath id="footer-letters">
          <text x="8" y="196" textLength="1170" lengthAdjust="spacingAndGlyphs">
            {siteConfig.name.toLowerCase()}
          </text>
        </clipPath>
        <pattern id="footer-pixels" width="7" height="7" patternUnits="userSpaceOnUse">
          <rect width="5.5" height="5.5" fill="var(--background)" opacity=".22" />
        </pattern>
        <filter id="ember-softness" x="-20%" y="-60%" width="140%" height="220%">
          <feGaussianBlur stdDeviation="27" />
        </filter>
      </defs>
      <g clipPath="url(#footer-letters)">
        <rect width="1200" height="260" fill="var(--wordmark-base)" />
        <g className={styles.embers}>
          <g filter="url(#ember-softness)" fill="none">
            <path d="M-400 20 Q-50 -70 160 135 T590 145 T1040 154 T1650 35" stroke="#c83709" strokeWidth="155" />
            <path d="M-400 20 Q-50 -70 160 135 T590 145 T1040 154 T1650 35" stroke="#ff702d" strokeWidth="68" />
            <path d="M-320 175 Q40 290 300 140 T755 180 T1250 155 T1660 200" stroke="var(--wordmark-shade)" strokeWidth="57" />
          </g>
        </g>
        <rect width="1200" height="260" fill="url(#footer-pixels)" />
      </g>
    </svg>
  )
}

export function Footer() {
  return (
    <footer className="relative mt-auto border-t border-border/70">
      <DeploymentGrid variant="margins" />
      <Container className="relative">
        <div className={styles.directory}>
          <div>
            <Logo />
            <p className="mt-4 text-sm text-muted-foreground">{siteConfig.positioning}</p>
            <a className="mt-2 inline-block text-sm" href={`mailto:${siteConfig.emails.hello}`}>{siteConfig.emails.hello}</a>
          </div>
          <nav aria-label="Footer">
            {footerNav.map(group => (
              <div key={group.title}>
                <h2 className="mb-3 font-heading text-sm font-medium">{group.title}</h2>
                <ul>
                  {group.links.map(link => (
                    <li key={link.href}>
                      <Link href={link.href} className="inline-flex min-h-9 items-center text-sm text-muted-foreground">
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-border/70 py-6 text-sm text-muted-foreground">
          <p className="flex flex-wrap items-center gap-2">
            &copy; {new Date().getFullYear()} {siteConfig.name} by
            <span role="img" aria-label={siteConfig.operator} className={styles.operator} />
          </p>
          <p>Built for African developers and everyone else.</p>
        </div>
      </Container>
      <EmberWordmark />
    </footer>
  )
}

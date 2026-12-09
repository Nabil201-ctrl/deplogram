import Link from "next/link"

import { homeCopy } from "@/content/home"
import { runtimes } from "@/content/runtimes"
import { Container } from "@/components/shared/container"
import { Icon } from "@/components/shared/icon"
import { FadeInUp } from "@/components/shared/motion/fade-in-up"
import { SectionWrapper } from "@/components/shared/section-wrapper"

/**
 * Post-hero editorial statement + clean borderless 2-column mark strip modeled on 21st.dev:
 * bright lead with an ember underline, muted continuation, and borderless typographic marks
 * (zero pill borders or checkmark clutter).
 */
export function TrustStrip() {
  const { lead, highlight, tail, includedLabel, capabilities } = homeCopy.trust

  return (
    <SectionWrapper spacing="compact" className="py-16 sm:py-24">
      <Container>
        <FadeInUp>
          <p className="max-w-4xl font-heading text-[clamp(1.75rem,1.2rem+1.8vw,2.65rem)] leading-[1.15] font-medium tracking-[-0.03em] text-balance">
            <span className="text-foreground">
              {lead}{" "}
              <span className="underline decoration-brand decoration-[2.5px] underline-offset-[6px]">{highlight}</span>
            </span>{" "}
            <span className="text-muted-foreground">{tail}</span>
          </p>

          <div className="mt-12 grid items-end gap-10 lg:grid-cols-[1.15fr_1fr] lg:gap-16">
            {/* Left: borderless runtime marks */}
            <ul className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
              {runtimes.map((runtime) => (
                <li key={runtime.id}>
                  <Link
                    href={`/runtimes#${runtime.id}`}
                    className="group inline-flex items-center gap-2.5 text-[0.9375rem] font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <Icon
                      name={runtime.icon}
                      size="sm"
                      className="shrink-0 text-muted-foreground/80 transition-colors group-hover:text-brand-ink"
                    />
                    <span>{runtime.name}</span>
                  </Link>
                </li>
              ))}
            </ul>

            {/* Right: what's included underneath */}
            <div className="grid gap-4">
              <p className="text-xs font-medium text-muted-foreground/75">{includedLabel}</p>
              <ul className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
                {capabilities.map((cap) => (
                  <li
                    key={cap.label}
                    className="inline-flex items-center gap-2 text-sm font-medium text-muted-foreground"
                  >
                    <Icon name={cap.icon} size="xs" className="shrink-0 text-muted-foreground/80" />
                    <span className="truncate">{cap.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </FadeInUp>
      </Container>
    </SectionWrapper>
  )
}

import { createMetadata } from "@/lib/metadata"
import { aboutCopy, principles } from "@/content/about"
import { homeCopy } from "@/content/home"
import { Container } from "@/components/shared/container"
import { SectionWrapper } from "@/components/shared/section-wrapper"
import { CtaBand } from "@/components/marketing/cta-band"
import { FeatureGrid } from "@/components/marketing/feature-grid"
import { SimpleHero } from "@/components/marketing/simple-hero"
import { SectionHeader } from "@/components/marketing/section-header"
import { StoryBlock } from "@/components/marketing/story-block"

export const metadata = createMetadata({
  title: "About Deplogram",
  description: "Deplogram is a lightweight developer cloud built by NairaCloud — deployment at the core, with a focused toolkit around it.",
  path: "/about",
})

export default function AboutPage() {
  const { hero, story, quote } = aboutCopy
  return (
    <>
      <SimpleHero title={hero.title} primary={{ label: "Start deploying", href: "/signup" }} secondary={{ label: "Contact us", href: "/contact" }} />
      <StoryBlock eyebrow="Our story" title={story.title} paragraphs={story.paragraphs} mission={quote} />
      <SectionWrapper>
        <Container>
          <SectionHeader {...homeCopy.principles} />
          <FeatureGrid items={principles} columns={3} className="mt-12 sm:mt-16" />
        </Container>
      </SectionWrapper>
      <CtaBand {...homeCopy.cta} />
    </>
  )
}

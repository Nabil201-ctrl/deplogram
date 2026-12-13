import { siteConfig } from "@/lib/site"
import { createMetadata } from "@/lib/metadata"
import { aboutCopy, principles } from "@/content/about"
import { homeCopy } from "@/content/home"
import { CtaBand } from "@/components/marketing/cta-band"
import { FeatureGrid } from "@/components/marketing/feature-grid"
import { SimpleHero } from "@/components/marketing/simple-hero"
import { Chapter } from "@/components/marketing/chapter"
import { DeploymentWave } from "@/components/marketing/deployment-wave"

export const metadata = createMetadata({
  title: "About Deplogram",
  description: `Deplogram is a lightweight developer cloud built by ${siteConfig.operator} — deployment at the core, with a focused toolkit around it.`,
  path: "/about",
})

export default function AboutPage() {
  const { hero, story, quote } = aboutCopy
  return (
    <>
      <SimpleHero symbol="about" title={hero.title} description={hero.description} primary={{ label: "Start deploying", href: "/signup" }} secondary={{ label: "Contact us", href: "/contact" }} />
      <Chapter label="Our story" title={story.title}>
        <div className="grid gap-5 p-6 text-lg leading-relaxed text-pretty text-muted-foreground sm:p-12">
          {story.paragraphs.map(text => <p key={text}>{text}</p>)}
        </div>
      </Chapter>
      <div className="relative px-6 pt-16 pb-28 text-center sm:pt-24 sm:pb-36">
        <p className="mx-auto max-w-3xl font-heading text-3xl leading-tight tracking-tight text-balance sm:text-4xl">{quote}</p>
        <div className="absolute inset-0 mx-auto max-w-6xl"><DeploymentWave /></div>
      </div>
      <Chapter wide label="Our principles" title="How we build *Deplogram.*" description="Our design decisions start with what you need to ship, understand and maintain a running app.">
        <FeatureGrid items={principles} columns={3} />
      </Chapter>
      <CtaBand {...homeCopy.cta} />
    </>
  )
}

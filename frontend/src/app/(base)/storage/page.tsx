
import { createMetadata } from "@/lib/metadata"
import { homeCopy } from "@/content/home"
import { storageActions, storageFeatures } from "@/content/workspace"
import type { FeatureItem } from "@/content/types"
import { Container } from "@/components/shared/container"
import { FadeInUp } from "@/components/shared/motion/fade-in-up"
import { SectionWrapper } from "@/components/shared/section-wrapper"
import { CtaBand } from "@/components/marketing/cta-band"
import { FeatureGrid } from "@/components/marketing/feature-grid"
import { FeatureStack } from "@/components/marketing/feature-stack"
import { SimpleHero } from "@/components/marketing/simple-hero"
import { ProductStage } from "@/components/marketing/product-cards"
import { SectionHeader } from "@/components/marketing/section-header"
import { StorageMock } from "@/components/marketing/storage-mock"
import { StorageIllustration } from "@/components/marketing/product-illustrations"
import { ScreenSwitch } from "@/components/shared/screen-switch"

export const metadata = createMetadata({
  title: "File storage for developers",
  description: "Simple, developer-oriented file and object storage beside your NairaCloud Deplogram projects: usage, folders, upload, search, sort and delete.",
  path: "/storage",
})

const actionDescriptions: Record<string, string> = {
  Upload: "Drop files in, or pick them from your machine.",
  "New folder": "Organise by project, environment or anything else.",
  Search: "Find a file by name without scrolling.",
  Sort: "By name, size or last modified.",
  Delete: "With a clear confirmation, every time.",
}

const mechanics: readonly FeatureItem[] = [
  { title: "Usage", description: "How much you've stored, at a glance.", icon: "gauge" },
  ...storageActions.map((action) => ({ title: action.label, description: actionDescriptions[action.label] ?? "", icon: action.icon })),
]

export default function StoragePage() {
  return (
    <>
      <SimpleHero title={homeCopy.storage.title} primary={{ label: "Join the space", href: "/signup" }} secondary={{ label: "How deployment works", href: "/deploy" }} />

      <SectionWrapper spacing="compact">
        <Container className="grid items-center gap-12 lg:grid-cols-[1.5fr_1fr] lg:gap-16">
          <FadeInUp distance={28} className="min-w-0">
            <ProductStage variant="b" source="lime" className="py-8 sm:py-12 lg:px-10 lg:py-12">
              <ScreenSwitch desktop={<StorageMock />} mobile={<StorageIllustration />} />
            </ProductStage>
          </FadeInUp>
          <FeatureStack items={storageFeatures} />
        </Container>
      </SectionWrapper>

      <SectionWrapper>
        <Container>
          <SectionHeader eyebrow="Mechanics" title="Everything where you'd *expect it.*" description="Six controls. No new vocabulary to learn." />
          <FeatureGrid items={mechanics} columns={3} className="mt-12 sm:mt-16" />
        </Container>
      </SectionWrapper>

      <CtaBand {...homeCopy.cta} />
    </>
  )
}

import { Chapter, GuideRows } from "@/components/marketing/chapter"
import { StorageEstimate } from "@/components/marketing/product-labs"
import Link from "next/link"
import { createMetadata } from "@/lib/metadata"
import { homeCopy } from "@/content/home"
import { storageFeatures } from "@/content/workspace"
import { CtaBand } from "@/components/marketing/cta-band"
import { SimpleHero } from "@/components/marketing/simple-hero"

export const metadata = createMetadata({
  title: "File storage for developers",
  description: homeCopy.storage.description,
  path: "/storage",
})

export default function StoragePage() {
  return (
    <>
      <SimpleHero symbol="storage" title={homeCopy.storage.title} description={homeCopy.storage.description} primary={{ label: "Start deploying", href: "/signup" }} secondary={{ label: "How deployment works", href: "/deploy" }} />

      <Chapter label="Storage calculator" title="How much space *will you need?*"
        description="Adjust the file count and average size to estimate the space your assets will use."
        aside={<Link className="w-fit text-sm hover:text-brand-ink" href="/pricing#plans">Compare storage plans &rarr;</Link>}>
        <StorageEstimate />
      </Chapter>
      <Chapter label="File management" title="Keep project files *organized.*"
        description="Group assets by project or environment so you can find the right file when you need it.">
        <GuideRows items={storageFeatures} />
      </Chapter>

      <CtaBand {...homeCopy.cta} />
    </>
  )
}

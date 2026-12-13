import { Chapter, GuideRows } from "@/components/marketing/chapter"
import { CodeExample } from "@/components/marketing/product-labs"
import { createMetadata } from "@/lib/metadata"
import { homeCopy } from "@/content/home"
import { codepadActions } from "@/content/workspace"
import { CtaBand } from "@/components/marketing/cta-band"
import { SimpleHero } from "@/components/marketing/simple-hero"

export const metadata = createMetadata({
  title: "CodePad — online code editor with run and deploy",
  description: homeCopy.codepad.description,
  path: "/codepad",
})

export default function CodePadPage() {
  return (
    <>
      <SimpleHero symbol="codepad" title={homeCopy.codepad.title} description={homeCopy.codepad.description} primary={{ label: "Start deploying", href: "/signup" }} secondary={{ label: "How deployment works", href: "/deploy" }} />

      <Chapter label="Interactive example" title="See your edits *take shape.*"
        description="Pick a shape and a color. The CSS and the preview update together. Copy the result into your project.">
        <CodeExample />
      </Chapter>
      <Chapter label="Editor shortcuts" title="From a first draft to a *live app.*"
        description="Run your code as you work, save it to your project and deploy from the same tab.">
        <GuideRows items={codepadActions.map((item, i) => ({
          title: item.label, icon: item.icon, meta: item.shortcut,
          description: [
            "Check the output and fix errors before you publish.",
            "Keep your latest changes with the project.",
            "See how your web project renders in the browser.",
            "Send the saved project through the deployment pipeline.",
          ][i],
        }))} />
      </Chapter>

      <CtaBand {...homeCopy.cta} />
    </>
  )
}

import { Chapter, GuideRows } from "@/components/marketing/chapter"
import { createMetadata } from "@/lib/metadata"
import { homeCopy } from "@/content/home"
import { apis, utilities } from "@/content/tools"
import { ApiExplorer } from "@/components/marketing/api-explorer"
import { CtaBand } from "@/components/marketing/cta-band"
import { SimpleHero } from "@/components/marketing/simple-hero"
import { ToolPlayground } from "@/components/marketing/tool-playground"

export const metadata = createMetadata({
  title: "Developer utilities and APIs",
  description: homeCopy.tools.description,
  path: "/tools",
})

export default function ToolsPage() {
  return (
    <>
      <SimpleHero symbol="utilities" title={homeCopy.tools.title} description={homeCopy.tools.description} primary={{ label: "Start deploying", href: "/signup" }} secondary={{ label: "Try the utilities", href: "#utilities" }} />

      <Chapter id="utilities" wide label="Browser playground" title="Try a tool *right here.*"
        description="Format JSON, convert Base64 or inspect a JWT. These examples run locally in your browser.">
        <ToolPlayground />
      </Chapter>
      <Chapter label="More utilities" title="Test the *details.*" description="Use the rest of the toolkit in your workspace.">
        <GuideRows items={utilities.slice(3).map(tool => ({ ...tool, meta: tool.sample }))} />
      </Chapter>
      <Chapter id="apis" wide label="API explorer" title="Four APIs, *one key.*"
        description="Select an endpoint to preview a sample request and response. These examples do not send live requests.">
        <ApiExplorer apis={apis} />
      </Chapter>

      <CtaBand {...homeCopy.cta} />
    </>
  )
}

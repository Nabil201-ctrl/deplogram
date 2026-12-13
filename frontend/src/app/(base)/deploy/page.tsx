import { Chapter, GuideRows, PipelineArt } from "@/components/marketing/chapter"
import { createMetadata } from "@/lib/metadata"
import { backendResponsibilities, deploySteps, lifecycle, failureStates } from "@/content/deploy"
import { homeCopy } from "@/content/home"
import { runtimeConfigFields } from "@/content/runtimes"
import { CtaBand } from "@/components/marketing/cta-band"
import { SimpleHero } from "@/components/marketing/simple-hero"
import { PrinciplesGrid } from "@/components/marketing/principles-grid"
import { SpecRows } from "@/components/marketing/spec-rows"

export const metadata = createMetadata({
  title: "Deploy apps from GitHub in minutes",
  description: homeCopy.deploy.description,
  path: "/deploy",
})

export default function DeployPage() {
  return (
    <>
      <SimpleHero symbol="deploy" title={homeCopy.deploy.title} description={homeCopy.deploy.description} primary={{ label: "Start deploying", href: "/signup" }} secondary={{ label: "See the runtimes", href: "/runtimes" }} />

      <Chapter label="01 / Setup" aside={<PipelineArt />} title="From your repository to a *live URL.*"
        description="Choose what to ship. Deplogram handles the build and gives you an address to share.">
        <GuideRows items={deploySteps.map(step => ({ title: step.title, description: step.detail }))} />
      </Chapter>

      <Chapter label="02 / Configuration" title="Review your *defaults.*"
        description="Keep the detected settings or adapt them to your app.">
        <SpecRows rows={runtimeConfigFields} />
      </Chapter>

      <Chapter id="lifecycle" wide label="03 / Release status" title="Follow a *deployment.*"
        description="A build produces an artifact. The deployment is ready when the app passes its health checks and starts serving traffic.">
        <ol className="grid gap-px bg-border lg:grid-cols-5">
          {lifecycle.map((stage, i) => (
            <li key={stage.state} className="relative flex flex-col gap-4 bg-background p-6">
              <span className="flex items-center gap-3 font-mono text-sm">
                <span className="size-2 bg-brand motion-safe:animate-pulse" style={{ animationDelay: `${i * .4}s` }} />
                {stage.state}
              </span>
              <p className="text-sm leading-relaxed text-muted-foreground">{stage.description}</p>
            </li>
          ))}
        </ol>
        <details className="border-t">
          <summary className="cursor-pointer px-6 py-5 font-heading text-lg">What do the failure states mean?</summary>
          <GuideRows items={failureStates.map(item => ({ title: item.state, description: item.description, icon: "circle-x" }))} />
        </details>
      </Chapter>

      <Chapter wide label="04 / Infrastructure" title="What Deplogram *manages.*" description="From the first dependency install to the next health check, these tasks run for every release.">
        <PrinciplesGrid items={backendResponsibilities} />
      </Chapter>

      <CtaBand {...homeCopy.cta} />
    </>
  )
}

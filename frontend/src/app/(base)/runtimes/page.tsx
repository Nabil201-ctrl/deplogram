import { createMetadata } from "@/lib/metadata"
import { homeCopy } from "@/content/home"
import { runtimeConfigFields, runtimes } from "@/content/runtimes"
import { Chapter } from "@/components/marketing/chapter"
import { CtaBand } from "@/components/marketing/cta-band"
import { SimpleHero } from "@/components/marketing/simple-hero"
import { SpecRows } from "@/components/marketing/spec-rows"
import { Icon } from "@/components/shared/icon"

export const metadata = createMetadata({
  title: "Runtimes: Next.js, Node.js, Python, PHP, Go, Docker",
    description:
      "Vite, Next.js, Node.js, Python, PHP, Go, Static Sites and Docker — how each of Deplogram's eight runtimes builds and runs.",
  path: "/runtimes",
})


export default function RuntimesPage() {
  return (
    <>
      <SimpleHero symbol="runtimes" title="Find your *runtime.*" description="Compare build commands, startup commands and ports for all eight supported runtimes." primary={{ label: "Start deploying", href: "/signup" }} secondary={{ label: "How deployment works", href: "/deploy" }} />

      <Chapter wide label="Runtime reference" title="Compare *build settings.*" description="These commands are examples. Open a runtime to see how Deplogram builds and serves it.">
        <div className="hidden grid-cols-[3fr_4fr_3fr_2fr] border-b bg-muted/30 px-7 py-4 text-sm text-muted-foreground lg:grid">
          <span>Runtime</span><span>Build command</span><span>Start command</span><span>Port</span>
        </div>
        {runtimes.map(runtime => (
          <details id={runtime.id} key={runtime.id} className="group scroll-mt-20 border-b last:border-0 target:bg-brand/5">
            <summary className="grid cursor-pointer list-none gap-y-3 p-5 hover:bg-muted/30 lg:grid-cols-[3fr_4fr_3fr_2fr] lg:items-center lg:p-7 [&::-webkit-details-marker]:hidden">
              <span className="flex items-center gap-3 font-heading text-xl tracking-tight">
                <Icon name={runtime.icon} size="lg" />{runtime.name}
              </span>
              {[runtime.buildCommand, runtime.startCommand, runtime.port].map((value, index) => (
                <span key={index} className="flex min-w-0 items-center justify-between gap-2 lg:pr-3">
                  <span className="text-sm text-muted-foreground lg:hidden">{["Build", "Start", "Port"][index]}</span>
                  <code className="text-right text-xs break-words lg:text-left lg:text-sm">{value}</code>
                  {index === 2 && <Icon name="plus" className="ml-auto text-brand-ink transition-transform group-open:rotate-45" />}
                </span>
              ))}
            </summary>
            <div className="grid gap-4 bg-muted/30 p-6 text-sm leading-relaxed text-muted-foreground lg:grid-cols-[3fr_4fr_5fr]">
              <p className="text-foreground">{runtime.detail}</p><p>{runtime.build}</p><p>{runtime.run}</p>
            </div>
          </details>
        ))}
      </Chapter>
      <Chapter label="Configuration" title="Set your own *defaults.*" description="Review these settings before you deploy. Static projects do not need a start command or port.">
        <SpecRows rows={runtimeConfigFields} />
      </Chapter>
      <CtaBand {...homeCopy.cta} />
    </>
  )
}

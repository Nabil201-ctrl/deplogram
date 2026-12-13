import { Chapter } from "@/components/marketing/chapter"
import { createMetadata } from "@/lib/metadata"
import { contactChannels, isContactTopic } from "@/content/contact"
import { ContactChannels } from "@/components/marketing/contact-channels"
import { ContactForm } from "@/components/marketing/contact-form"
import { PageHeader } from "@/components/marketing/page-header"

export const metadata = createMetadata({
  title: "Contact",
  description: "Talk to the Deplogram team about support, enterprise infrastructure, partnerships, or press.",
  path: "/contact",
})

export default async function ContactPage(props: PageProps<"/contact">) {
  const { topic } = await props.searchParams
  const defaultTopic = isContactTopic(topic) ? topic : "general"

  return (
    <>
      <PageHeader
        eyebrow="Contact"
        title="Let's *talk.*"
        description="Questions about deployments, enterprise compute, or partnerships — send a note and a person will reply."
      />
      <Chapter label="Get in touch" title="Send a *message.*"
        description="For deployment issues, include the runtime and the first error from your logs. Leave out passwords, API keys and other secrets."
        aside={<ContactChannels channels={contactChannels} />}>
        <ContactForm key={defaultTopic} defaultTopic={defaultTopic} />
      </Chapter>
    </>
  )
}

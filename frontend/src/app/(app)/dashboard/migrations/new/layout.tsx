import { createMetadata } from "@/lib/metadata"

export const metadata = createMetadata({
  title: "New migration",
  description: "Connect a source server and start discovery.",
  path: "/dashboard/migrations/new",
})

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}

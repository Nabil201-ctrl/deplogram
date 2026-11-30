import { createMetadata } from "@/lib/metadata"

export const metadata = createMetadata({
  title: "Instance",
  description: "Instance details and management.",
  path: "/dashboard/instances/[id]",
})

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}

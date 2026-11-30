import { createMetadata } from "@/lib/metadata"

export const metadata = createMetadata({
  title: "Migration",
  description: "Migration progress, inventory, and cutover.",
  path: "/dashboard/migrations/[id]",
})

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}

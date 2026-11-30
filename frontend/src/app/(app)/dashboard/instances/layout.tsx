import { createMetadata } from "@/lib/metadata"

export const metadata = createMetadata({
  title: "Instances",
  description: "Manage your virtual private servers.",
  path: "/dashboard/instances",
})

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}

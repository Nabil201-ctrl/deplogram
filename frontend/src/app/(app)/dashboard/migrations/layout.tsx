import { createMetadata } from "@/lib/metadata"

export const metadata = createMetadata({
  title: "Migrations",
  description: "Move an existing server into Deplogram.",
  path: "/dashboard/migrations",
})

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}

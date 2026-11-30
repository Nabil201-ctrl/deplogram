import type { Metadata } from "next"

// The product app (Your Galley) lives here, under /dashboard. Not indexed.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div data-app className="flex min-h-full flex-1 flex-col">
      {children}
    </div>
  )
}

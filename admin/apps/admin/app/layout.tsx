import type { Metadata } from "next";
import { AdminShell } from "@/components/admin-shell";
import { Providers } from "@/components/providers";
import { SentryNextJsErrorBoundary, SentryClientComponentBoundary } from "./components/sentry-boundary";
import "./globals.css";

export const metadata: Metadata = { title: "Admin · NairaCloud", robots: { index: false, follow: false } };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="font-sans">
        <a href="#main" className="sr-only">Skip to content</a>
        <SentryNextJsErrorBoundary>
          <SentryClientComponentBoundary>
            <Providers>
              <AdminShell>
                {children}
              </AdminShell>
            </Providers>
          </SentryClientComponentBoundary>
        </SentryNextJsErrorBoundary>
      </body>
    </html>
  );
}
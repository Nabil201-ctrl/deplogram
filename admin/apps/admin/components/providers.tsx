"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { TooltipProvider } from "@nairacloud/ui";
import { ThemeProvider, useTheme } from "next-themes";
import { Toaster } from "sonner";
import { RealtimeProvider } from "./realtime-provider";

function ThemeAwareToaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      position="bottom-right"
      theme={resolvedTheme === "light" ? "light" : "dark"}
      toastOptions={{ style: { background: "var(--surface-hover)", border: "1px solid var(--border-hover)", color: "var(--text)" } }}
    />
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } }));
  return (
    <QueryClientProvider client={client}>
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
        <TooltipProvider delayDuration={200}>
          <RealtimeProvider>{children}</RealtimeProvider>
          <ThemeAwareToaster />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
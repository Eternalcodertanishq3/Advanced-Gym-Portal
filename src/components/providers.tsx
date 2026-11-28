"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { ThemeProvider } from "next-themes";
import { SessionProvider } from "next-auth/react";
import { Toaster } from "@/components/ui/sonner";
import { AnalyticsProvider } from "@/components/analytics-provider";
import { PostHogPageView } from "@/components/posthog-pageview";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Application Providers Wrapper
// ═══════════════════════════════════════════════════════════════

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60 * 1000, // 1 minute
            refetchOnWindowFocus: true,
            retry: 1,
            retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 30000),
          },
          mutations: {
            retry: 1,
          },
        },
      }),
  );

  return (
    <AnalyticsProvider>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <ThemeProvider
            attribute="class"
            defaultTheme="light"
            enableSystem={false}
            disableTransitionOnChange
          >
            {children}
            <PostHogPageView />
            <Toaster position="top-right" richColors duration={3000} />
          </ThemeProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AnalyticsProvider>
  );
}

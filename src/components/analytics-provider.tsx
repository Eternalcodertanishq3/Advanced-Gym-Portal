"use client";

import React, { useEffect, useState } from "react";
import type { PostHog } from "posthog-js";

/**
 * ═══════════════════════════════════════════════════════════════
 * 🦅 GymFlow SaaS — Client-Side PostHog Initializer Provider
 * Dynamically loads posthog-js only when NEXT_PUBLIC_POSTHOG_KEY is configured.
 * ═══════════════════════════════════════════════════════════════
 */
export const PostHogClientContext = React.createContext<PostHog | null>(null);

export function AnalyticsProvider({ children }: { children: React.ReactNode }) {
  const [client, setClient] = useState<PostHog | null>(null);

  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    if (!key) return;

    let cancelled = false;
    const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";

    import("posthog-js")
      .then(({ default: posthog }) => {
        if (cancelled) return;
        posthog.init(key, {
          api_host: host,
          person_profiles: "identified_only",
          capture_pageview: false,
          loaded: (ph) => {
            if (process.env.NODE_ENV === "development") {
              ph.debug();
            }
          },
        });
        setClient(posthog);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  return <PostHogClientContext.Provider value={client}>{children}</PostHogClientContext.Provider>;
}

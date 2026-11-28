"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useContext, useEffect, Suspense } from "react";
import { PostHogClientContext } from "@/components/analytics-provider";

/**
 * ═══════════════════════════════════════════════════════════════
 * 🦅 GymFlow SaaS — Dynamic Client-Side Router Pageview Tracker
 * ═══════════════════════════════════════════════════════════════
 */
function PostHogPageViewInner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const posthog = useContext(PostHogClientContext);

  useEffect(() => {
    if (pathname && posthog) {
      let url = window.origin + pathname;
      if (searchParams.toString()) {
        url = url + "?" + searchParams.toString();
      }
      posthog.capture("$pageview", { $current_url: url });
    }
  }, [pathname, searchParams, posthog]);

  return null;
}

export function PostHogPageView() {
  return (
    <Suspense fallback={null}>
      <PostHogPageViewInner />
    </Suspense>
  );
}

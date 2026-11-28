"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertCircle, Home, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { captureException } from "@/lib/error-logger";

export default function KioskError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    captureException(error, { digest: error.digest, area: "KioskErrorBoundary" });
  }, [error]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background p-6 text-center">
      <div className="mb-6 rounded-full bg-destructive/10 p-4 text-destructive">
        <AlertCircle className="h-12 w-12" />
      </div>
      <h1 className="mb-2 text-3xl font-bold tracking-tight text-foreground">
        Check-In Kiosk Recovery
      </h1>
      <p className="mb-8 max-w-md text-sm text-muted-foreground">
        The kiosk terminal encountered an unexpected issue. Tap reload to resume member check-ins.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-4">
        <Button onClick={reset} variant="outline" size="lg">
          <RefreshCcw className="mr-2 h-4 w-4" />
          Reload Kiosk
        </Button>
        <Button asChild size="lg" className="bg-brand-orange text-white hover:bg-brand-orange/90">
          <Link href="/login">
            <Home className="mr-2 h-4 w-4" />
            Staff Login
          </Link>
        </Button>
      </div>
      {error.digest && (
        <p className="mt-8 font-mono text-xs text-muted-foreground">Error ID: {error.digest}</p>
      )}
    </div>
  );
}

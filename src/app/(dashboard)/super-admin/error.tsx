"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertCircle, Home, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { captureException } from "@/lib/error-logger";

export default function SuperAdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    captureException(error, { digest: error.digest, area: "SuperAdminPortal" });
  }, [error]);

  return (
    <div className="flex min-h-[65vh] flex-col items-center justify-center p-6 text-center">
      <div className="mb-6 rounded-full bg-destructive/10 p-4 text-destructive">
        <AlertCircle className="h-10 w-10" />
      </div>
      <h1 className="mb-2 text-2xl font-bold tracking-tight text-foreground">
        Super Admin Portal Error
      </h1>
      <p className="mb-6 max-w-md text-sm text-muted-foreground">
        Something went wrong while loading this section. You can retry or return to the overview.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button onClick={reset} variant="outline">
          <RefreshCcw className="mr-2 h-4 w-4" />
          Try again
        </Button>
        <Button asChild className="bg-brand-orange text-white hover:bg-brand-orange/90">
          <Link href="/super-admin">
            <Home className="mr-2 h-4 w-4" />
            Portal Home
          </Link>
        </Button>
      </div>
      {error.digest && (
        <p className="mt-6 font-mono text-xs text-muted-foreground">Error ID: {error.digest}</p>
      )}
    </div>
  );
}

"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BrandBadge } from "@/components/brand/paw-mark";
import { reportClientError } from "@/components/common/report-client-error";
import type { ClientErrorSource } from "@/lib/client-error-report";

export function AppErrorView({
  error,
  reset,
  source,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  source: ClientErrorSource;
}) {
  React.useEffect(() => {
    reportClientError(source, error);
  }, [error, source]);

  return (
    <main
      id="main-content"
      role="alert"
      aria-labelledby="app-error-title"
      className="flex min-h-screen flex-col items-center justify-center bg-surface p-6"
    >
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-elevated">
        <div className="mx-auto flex items-center justify-center gap-2">
          <BrandBadge className="h-9 w-9 shadow-sm" />
        </div>
        <div className="mx-auto mt-5 flex h-12 w-12 items-center justify-center rounded-2xl border border-destructive/20 bg-destructive-subtle text-destructive-subtle-foreground">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1
          id="app-error-title"
          className="mt-4 font-heading text-2xl font-semibold tracking-tight text-foreground"
        >
          Something went wrong
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          We logged the error. Try again, or return to the dashboard if it
          keeps happening.
        </p>
        {error?.digest ? (
          <p className="mt-3 inline-block rounded-md border border-border bg-surface-sunken px-2.5 py-1 font-mono text-xs text-muted-foreground">
            Ref: {error.digest}
          </p>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <Button onClick={reset} className="gap-2">
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Try Again
          </Button>
          <Button variant="outline" asChild className="gap-2">
            <Link href="/">
              <Home className="h-4 w-4" aria-hidden="true" />
              Dashboard
            </Link>
          </Button>
        </div>
      </div>
    </main>
  );
}

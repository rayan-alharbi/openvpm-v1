"use client";

import { useState } from "react";
import Link from "next/link";
import { Stethoscope } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export function UnfinishedFieldVisits() {
  const [offset, setOffset] = useState(0);
  const visits = trpc.dashboard.unfinishedFieldVisits.useQuery(
    { offset },
    {
      refetchInterval: 60000,
    },
  );
  if (visits.isLoading || (!visits.error && !visits.data?.enabled)) return null;
  const itemCount = visits.data?.items.length ?? 0;

  return (
    <section
      className="rounded-xl border border-border bg-card p-6 shadow-card"
      aria-labelledby="unfinished-field-visits"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-warning-subtle text-warning-subtle-foreground">
            <Stethoscope className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2
                id="unfinished-field-visits"
                className="font-heading text-base font-semibold text-foreground"
              >
                Unfinished field visits
              </h2>
              {itemCount > 0 ? (
                <Badge variant="warning">{itemCount}</Badge>
              ) : null}
            </div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Return to notes and closeout after your farm calls. Taking payment
              does not sign or finish a clinical record.
            </p>
          </div>
        </div>
      </div>

      {visits.error ? (
        <div
          className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-destructive/25 bg-destructive-subtle px-4 py-3 text-sm text-destructive-subtle-foreground"
          role="alert"
        >
          <span>Could not load unfinished visits.</span>
          <Button variant="outline" size="xs" onClick={() => visits.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <>
          <ul className="mt-4 divide-y divide-border rounded-lg border border-border bg-surface/40">
            {visits.data?.items.map((visit) => (
              <li
                key={visit.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <span className="font-medium text-foreground">
                    {visit.patientName}
                  </span>
                  <p className="text-xs text-muted-foreground">
                    Notes or closeout pending
                  </p>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <Link href={`/encounters/${visit.id}`}>Resume visit</Link>
                </Button>
              </li>
            ))}
          </ul>
          {!visits.data?.items.length ? (
            <p className="mt-4 text-sm text-muted-foreground">
              No unfinished field visits on this page.
            </p>
          ) : null}
          {offset > 0 || visits.data?.hasMore ? (
            <div className="mt-4 flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0 || visits.isFetching}
                onClick={() => setOffset(Math.max(0, offset - 20))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!visits.data?.hasMore || visits.isFetching}
                onClick={() => setOffset(offset + 20)}
              >
                Next
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

const TABLE_SKELETON_WIDTHS = ["w-16", "w-24", "w-20", "w-28", "w-32"];

export function PageLoading({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex min-h-[300px] items-center justify-center",
        className,
      )}
    >
      <div className="flex flex-col items-center gap-2.5">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-card shadow-card">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
        </span>
        <p className="text-sm font-medium text-muted-foreground">Loading...</p>
      </div>
    </div>
  );
}

export function TableSkeleton({
  rows = 5,
  cols = 4,
}: {
  rows?: number;
  cols?: number;
}) {
  return (
    <div className="mt-6 overflow-hidden rounded-xl border border-border bg-card shadow-card">
      <div className="border-b border-border bg-surface-sunken/70 px-4 py-3">
        <div className="flex gap-8">
          {Array.from({ length: cols }).map((_, i) => (
            <Skeleton key={i} className="h-3.5 w-20" />
          ))}
        </div>
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="flex items-center gap-8 border-b border-border/80 px-4 py-3.5 last:border-0"
        >
          {Array.from({ length: cols }).map((_, j) => (
            <Skeleton
              key={j}
              className={cn(
                "h-4",
                TABLE_SKELETON_WIDTHS[(i + j) % TABLE_SKELETON_WIDTHS.length],
              )}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function CardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-xl border border-border bg-card p-5 shadow-card"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-2">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-7 w-16" />
            </div>
            <Skeleton className="h-9 w-9 rounded-lg" />
          </div>
          <Skeleton className="mt-4 h-3 w-32" />
        </div>
      ))}
    </div>
  );
}

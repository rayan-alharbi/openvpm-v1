import * as React from "react";
import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

interface StatCardProps {
  label: string;
  value: React.ReactNode;
  description?: string;
  icon?: LucideIcon;
  tone?: "primary" | "success" | "warning" | "info" | "neutral";
  href?: string;
  className?: string;
}

const TONE_STYLES: Record<NonNullable<StatCardProps["tone"]>, string> = {
  primary: "bg-primary/10 text-primary",
  success: "bg-success-subtle text-success-subtle-foreground",
  warning: "bg-warning-subtle text-warning-subtle-foreground",
  info: "bg-info-subtle text-info-subtle-foreground",
  neutral: "bg-muted text-muted-foreground",
};

/**
 * Compact clinical metric tile with tabular-nums value, crisp label hierarchy,
 * and optional drill-down link.
 */
export function StatCard({
  label,
  value,
  description,
  icon: Icon,
  tone = "primary",
  href,
  className,
}: StatCardProps) {
  const inner = (
    <div
      className={cn(
        "flex h-full flex-col justify-between rounded-xl border border-border bg-card p-5 shadow-card transition-all duration-150",
        href && "hover:border-primary/40 hover:shadow-elevated",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <p className="mt-1.5 font-heading text-2xl font-bold tracking-tight text-foreground tabular-data">
            {value}
          </p>
        </div>
        {Icon ? (
          <span
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
              TONE_STYLES[tone],
            )}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
          </span>
        ) : null}
      </div>
      {description ? (
        <p className="mt-3 text-xs text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );

  if (href) {
    return (
      <Link
        href={href}
        className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        {inner}
      </Link>
    );
  }

  return inner;
}

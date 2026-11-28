import * as React from "react";
import { cn } from "@/lib/utils";

type StatusTone = "success" | "warning" | "destructive" | "info" | "neutral" | "primary";

const PILL_TONES: Record<StatusTone, { container: string; dot: string }> = {
  primary: {
    container: "border-primary/20 bg-primary/10 text-primary",
    dot: "bg-primary",
  },
  success: {
    container: "border-success/20 bg-success-subtle text-success-subtle-foreground",
    dot: "bg-success",
  },
  warning: {
    container: "border-warning/25 bg-warning-subtle text-warning-subtle-foreground",
    dot: "bg-warning",
  },
  destructive: {
    container: "border-destructive/20 bg-destructive-subtle text-destructive-subtle-foreground",
    dot: "bg-destructive",
  },
  info: {
    container: "border-info/20 bg-info-subtle text-info-subtle-foreground",
    dot: "bg-info",
  },
  neutral: {
    container: "border-border bg-muted text-muted-foreground",
    dot: "bg-muted-foreground",
  },
};

export function StatusPill({
  label,
  tone = "neutral",
  dot = true,
  className,
}: {
  label: React.ReactNode;
  tone?: StatusTone;
  dot?: boolean;
  className?: string;
}) {
  const style = PILL_TONES[tone];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize tabular-data",
        style.container,
        className,
      )}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", style.dot)}
        />
      ) : null}
      <span>{label}</span>
    </span>
  );
}

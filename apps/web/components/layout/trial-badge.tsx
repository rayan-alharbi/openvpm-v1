"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import { AlertTriangle, Clock, CreditCard, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { trialCalendarDaysLeft } from "@/lib/billing/trial-days";

/**
 * Trial countdown / read-only indicator in the TopBar. Admin-only and hidden on
 * self-host (billing not enforced) or once a paid subscription is active.
 */
export function TrialBadge() {
  const { data: session, status } = useSession();
  const isAdmin = status === "authenticated" && session?.user?.role === "admin";

  const { data, isLoading, error } = trpc.subscription.get.useQuery(undefined, {
    enabled: isAdmin,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  if (!isAdmin) return null;

  if (isLoading) {
    return (
      <span
        aria-label="Checking billing status"
        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-3 py-1 text-xs font-medium text-muted-foreground"
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Billing
      </span>
    );
  }

  if (error || !data) {
    return (
      <Link
        href="/settings?tab=billing"
        className="inline-flex items-center gap-1.5 rounded-full border border-destructive/25 bg-destructive-subtle px-3 py-1 text-xs font-medium text-destructive-subtle-foreground transition-colors hover:bg-destructive/15"
      >
        <AlertTriangle className="h-3.5 w-3.5" />
        Billing status unavailable
      </Link>
    );
  }

  if (!data.billingEnforced || data.billingStatus === "active") {
    return null;
  }

  if (data.billingStatus === "past_due") {
    return (
      <Link
        href="/settings?tab=billing"
        className="inline-flex items-center gap-1.5 rounded-full border border-warning/30 bg-warning-subtle px-3 py-1 text-xs font-medium text-warning-subtle-foreground transition-colors hover:opacity-90"
      >
        <CreditCard className="h-3.5 w-3.5" />
        Payment retrying · Review billing
      </Link>
    );
  }

  if (data.billingStatus === "unpaid") {
    return (
      <Link
        href="/settings?tab=billing"
        className="inline-flex items-center gap-1.5 rounded-full border border-destructive/25 bg-destructive-subtle px-3 py-1 text-xs font-medium text-destructive-subtle-foreground transition-colors hover:bg-destructive/15"
      >
        <CreditCard className="h-3.5 w-3.5" />
        Payment unpaid · Read only
      </Link>
    );
  }

  if (data.hasSubscription) {
    return (
      <Link
        href="/settings?tab=billing"
        className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
      >
        <CreditCard className="h-3.5 w-3.5" />
        Billing connected · Manage billing
      </Link>
    );
  }

  if (data.previewActive && data.previewEndsAt) {
    return (
      <Link
        href="/settings?tab=billing"
        className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium tabular-data text-primary transition-colors hover:bg-primary/15"
      >
        <Clock className="h-3.5 w-3.5" />
        {previewTimeLeftLabel(data.previewEndsAt)} · Start free trial
      </Link>
    );
  }

  if (data.billingStatus === "none" && !data.trialEndsAt) {
    return (
      <Link
        href="/settings?tab=billing"
        className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
      >
        <CreditCard className="h-3.5 w-3.5" />
        Start trial · Add a card
      </Link>
    );
  }

  const trialing = data.billingStatus === "trialing" && data.trialEndsAt;
  if (trialing) {
    const days = trialCalendarDaysLeft(data.trialEndsAt, data.timezone) ?? 0;
    const urgent = days <= 3;
    return (
      <Link
        href="/settings?tab=billing"
        aria-label="Activate account"
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium tabular-data transition-colors",
          urgent
            ? "border-warning/30 bg-warning-subtle text-warning-subtle-foreground hover:opacity-90"
            : "border-primary/25 bg-primary/10 text-primary hover:bg-primary/15",
        )}
      >
        <Clock className="h-3.5 w-3.5" />
        {days === 0
          ? "Trial ends today"
          : `${days} day${days === 1 ? "" : "s"} left in trial`}
        <span className="font-semibold">· Activate account</span>
      </Link>
    );
  }

  if (!data.hasFullAccess) {
    return (
      <Link
        href="/settings?tab=billing"
        className="inline-flex items-center gap-1.5 rounded-full border border-destructive/25 bg-destructive-subtle px-3 py-1 text-xs font-medium text-destructive-subtle-foreground transition-colors hover:bg-destructive/15"
      >
        <Clock className="h-3.5 w-3.5" />
        Trial ended, read only · Turn it back on
      </Link>
    );
  }

  return null;
}

/** "Preview: 2 days left", or hours on the last day. */
export function previewTimeLeftLabel(
  endsAt: Date | string,
  now: Date = new Date(),
): string {
  const msLeft = new Date(endsAt).getTime() - now.getTime();
  const hours = Math.max(1, Math.ceil(msLeft / (60 * 60 * 1000)));
  if (hours < 24) return `Preview: ${hours}h left`;
  const days = Math.ceil(hours / 24);
  return `Preview: ${days} day${days === 1 ? "" : "s"} left`;
}

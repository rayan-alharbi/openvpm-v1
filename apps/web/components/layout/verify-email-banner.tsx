"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Mail, X, Loader2, Check } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";

const DISMISS_KEY = "ovpm_verify_email_dismissed";

// sessionStorage throws in some privacy modes and sandboxed frames. This banner
// renders in the dashboard shell, so an uncaught throw here would take the
// whole app down; treat storage as best-effort.
function readDismissed(): boolean {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDismissed() {
  try {
    sessionStorage.setItem(DISMISS_KEY, "1");
  } catch {
    // Dismissal still applies for this page view.
  }
}

/**
 * Soft email-verification nudge. Verification is NOT a gate (signup lands
 * straight in the trial); this is a non-blocking reminder shown only on the
 * hosted service while the signed-in user's email is unverified. Dismissible
 * for the session, with a one-click resend.
 */
export function VerifyEmailBanner() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const dismissLabel = isAr ? "إخفاء" : "Dismiss";
  const [dismissed, setDismissed] = useState(true);
  const { data, isLoading, error, refetch } = trpc.auth.me.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  const resend = trpc.auth.resendVerification.useMutation();

  useEffect(() => {
    setDismissed(readDismissed());
  }, []);

  function dismiss() {
    writeDismissed();
    setDismissed(true);
  }

  if (dismissed) return null;

  if (isLoading) {
    // Neutral, not amber: nothing needs doing yet, and most clinics never
    // see the warning state at all.
    return (
      <div
        role="status"
        className="flex items-center gap-3 border-b border-border bg-background px-4 py-1.5 text-xs text-muted-foreground sm:px-6"
      >
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
        <p className="flex-1">
          {isAr
            ? "جارٍ التحقق من حالة توثيق البريد الإلكتروني..."
            : "Checking email verification status..."}
        </p>
        <button
          type="button"
          onClick={dismiss}
          aria-label={dismissLabel}
          className="rounded p-1 hover:bg-accent hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex items-center gap-3 border-b border-destructive/25 bg-destructive-subtle px-6 py-2.5 text-sm text-destructive-subtle-foreground">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <p className="flex-1">
          {isAr
            ? "تعذّر التحقق من حالة توثيق البريد الإلكتروني."
            : "Unable to check email verification status."}
        </p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="inline-flex items-center gap-1.5 rounded-md border border-destructive/30 bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
        >
          {isAr ? "إعادة المحاولة" : "Retry"}
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label={dismissLabel}
          className="rounded p-1 hover:bg-black/5"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }

  if (!data.verificationEnabled || data.emailVerified) return null;

  const showResendAction =
    !resend.isSuccess ||
    Boolean(
      resend.data &&
        !resend.data.alreadyVerified &&
        !resend.data.verificationEmailSent &&
        !resend.data.verificationEmailPreviewed &&
        !resend.data.possiblySent,
    );

  return (
    <div className="flex w-full max-w-full flex-wrap items-center gap-x-3 gap-y-2 overflow-hidden border-b border-warning/25 bg-warning-subtle px-4 py-2.5 text-sm text-warning-subtle-foreground sm:px-6">
      <Mail className="hidden h-4 w-4 shrink-0 sm:block" />
      <p className="min-w-0 flex-1 basis-48 break-words">
        {resend.isSuccess && resend.data ? (
          <span className="inline-flex items-center gap-1.5">
            {resend.data.verificationEmailSent ||
            resend.data.verificationEmailPreviewed ? (
              <Check className="h-4 w-4" />
            ) : (
              <AlertTriangle className="h-4 w-4" />
            )}
            {resend.data.message}
          </span>
        ) : (
          <>
            {isAr
              ? `وثّق بريدك الإلكتروني${data.email ? ` (${data.email})` : ""} لحماية حسابك وضمان وصول التذكيرات.`
              : `Verify your email${data.email ? ` (${data.email})` : ""} to secure your account and keep reminders deliverable.`}
          </>
        )}
        {resend.error ? (
          <span className="mt-1 block text-xs text-destructive">
            {resend.error.message}
          </span>
        ) : null}
      </p>
      {showResendAction && (
        <button
          type="button"
          disabled={resend.isPending}
          onClick={() => resend.mutate()}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-warning/35 bg-background px-2.5 py-1 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-accent disabled:opacity-50"
        >
          {resend.isPending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : null}
          {isAr ? "إعادة إرسال الرسالة" : "Resend email"}
        </button>
      )}
      <button
        type="button"
        onClick={dismiss}
        aria-label={dismissLabel}
        className="shrink-0 rounded p-1 hover:bg-black/5"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

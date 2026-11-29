"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { AlertCircle, LockKeyhole } from "lucide-react";
import { fetchWithClientTimeout } from "@/lib/client-fetch";
import { useTranslation } from "@/lib/i18n";

export default function PortalAccessPage() {
  const { token } = useParams<{ token: string }>();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const fallbackError = isAr
    ? "تعذّر فتح البوابة. اطلب من عيادتك رابطًا جديدًا."
    : "Unable to open the portal. Please ask your clinic for a new link.";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function continueToPortal() {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetchWithClientTimeout("/api/portal/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      // A gateway error page is not JSON; fall back to a friendly message
      // instead of showing a parser error.
      const body = (await response.json().catch(() => ({}))) as {
        redirectTo?: string;
        error?: string;
      };
      if (!response.ok || body.redirectTo !== "/portal") {
        throw new Error(isAr ? fallbackError : body.error || fallbackError);
      }
      window.location.replace(body.redirectTo);
    } catch (cause) {
      setError(
        !isAr && cause instanceof Error && cause.message
          ? cause.message
          : fallbackError,
      );
      setLoading(false);
    }
  }

  return (
    <section className="mx-auto max-w-md rounded-2xl border border-border bg-card p-7 text-center shadow-card">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
        <LockKeyhole className="h-6 w-6" aria-hidden="true" />
      </span>
      <h1 className="mt-4 text-xl font-semibold text-foreground">
        {isAr ? "افتح بوابة حيوانك الأليف الآمنة" : "Open your secure pet portal"}
      </h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {isAr
          ? "هذا الرابط الخاص يُستخدم مرة واحدة وتنتهي صلاحيته قريبًا. المتابعة تُنشئ جلسة آمنة على هذا الجهاز وتزيل الرابط من شريط العنوان."
          : "This private link can be used once and expires shortly. Continuing creates a secure session on this device and removes the link from your address bar."}
      </p>
      <button
        type="button"
        onClick={continueToPortal}
        disabled={loading}
        className="mt-6 inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading
          ? isAr
            ? "جارٍ فتح البوابة…"
            : "Opening portal…"
          : isAr
            ? "المتابعة بأمان"
            : "Continue securely"}
      </button>
      {error ? (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive-subtle p-3 text-start text-sm text-destructive-subtle-foreground"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}
    </section>
  );
}

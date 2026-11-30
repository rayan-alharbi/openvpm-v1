"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { MailCheck, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/layout/language-switcher";

function VerifyEmailInner() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";

  // Token links confirm the address. Recovery is intentionally authenticated:
  // signed-in users can resend from the in-app banner without exposing an
  // email-address endpoint that could invalidate another user's link.
  if (token) return <ConfirmToken token={token} />;
  return <VerificationRecovery />;
}

function ConfirmToken({ token }: { token: string }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [status, setStatus] = useState<"verifying" | "ok" | "error">("verifying");
  const ran = useRef(false);

  const verify = trpc.auth.verifyEmail.useMutation({
    onSuccess: () => setStatus("ok"),
    onError: () => setStatus("error"),
  });

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    verify.mutate({ token });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <Shell>
      {status === "verifying" && (
        <p
          className="mt-3 flex items-center justify-center gap-2 text-sm text-muted-foreground"
          role="status"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {isAr ? "جارٍ التحقق من بريدك الإلكتروني…" : "Verifying your email…"}
        </p>
      )}
      {status === "ok" && (
        <>
          <p className="mt-3 text-sm text-foreground" role="status">
            {isAr
              ? "تم تأكيد البريد الإلكتروني. يمكنك العودة إلى مساحة عملك."
              : "Email confirmed. You can return to your workspace."}
          </p>
          <Link
            href="/"
            className="mt-6 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            {isAr ? "افتح OpenVPM" : "Open OpenVPM"}
          </Link>
        </>
      )}
      {status === "error" && (
        <>
          <p className="mt-3 text-sm text-destructive" role="alert">
            {isAr
              ? "رابط التحقق غير صالح أو منتهي الصلاحية."
              : "This verification link is invalid or has expired."}
          </p>
          <Link
            href="/"
            className="mt-6 inline-block text-sm text-primary hover:underline"
          >
            {isAr ? "افتح OpenVPM لإعادة الإرسال" : "Open OpenVPM to resend"}
          </Link>
        </>
      )}
    </Shell>
  );
}

function VerificationRecovery() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <Shell>
      <div className="mt-4 flex justify-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <MailCheck className="h-6 w-6" aria-hidden="true" />
        </span>
      </div>
      <h2 className="mt-4 font-heading text-lg font-semibold text-foreground">
        {isAr ? "أكّد بريدك الإلكتروني" : "Confirm your email"}
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        {isAr
          ? "سجّل الدخول إلى OpenVPM واستخدم شريط التحقق لإرسال رابط جديد بأمان. أي رابط تحقق غير منتهي الصلاحية سيعمل."
          : "Sign in to OpenVPM and use the verification banner to send a new link securely. Any unexpired verification link will work."}
      </p>
      <Link
        href="/"
        className="mt-6 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
      >
        {isAr ? "افتح OpenVPM" : "Open OpenVPM"}
      </Link>
      <p className="mt-4 text-xs text-muted-foreground">
        {isAr
          ? "إذا كنت قد سجّلت الخروج، فسيطلب منك OpenVPM تسجيل الدخول أولًا."
          : "If you're signed out, OpenVPM will ask you to sign in first."}
      </p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main
      id="main-content"
      className="flex min-h-screen items-center justify-center bg-surface p-4"
    >
      <div className="w-full max-w-sm rounded-lg border border-border bg-card p-8 text-center">
        <div className="mb-2 flex justify-end">
          <LanguageSwitcher variant="minimal" />
        </div>
        <h1 className="font-heading text-2xl font-bold text-foreground">OpenVPM</h1>
        {children}
      </div>
    </main>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={null}>
      <VerifyEmailInner />
    </Suspense>
  );
}

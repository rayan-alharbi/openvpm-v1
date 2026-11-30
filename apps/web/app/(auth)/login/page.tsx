"use client";

import { Suspense, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
import {
  AUTH_EMAIL_MAX_LENGTH,
  isAuthEmailLengthValid,
} from "@/lib/auth-input-policy";
import { AUTH_PASSWORD_MAX_LENGTH } from "@/lib/auth-password-policy";
import { PawMark } from "@/components/brand/paw-mark";
import { DemoLogin } from "@/components/demo/demo-login";
import { isValidEmail } from "@/lib/utils";
import { safeAuthNextPath } from "@/lib/auth-redirect";
import { loginErrorMessage } from "@/lib/login-error-message";
import { useTranslation } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/layout/language-switcher";

const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE?.trim() === "true";

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          aria-label="Loading"
          className="flex min-h-screen items-center justify-center bg-surface"
        >
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      }
    >
      {DEMO_MODE ? <DemoLogin /> : <PracticeLogin />}
    </Suspense>
  );
}

function PracticeLogin() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const checkoutState = searchParams.get("checkout");
  const nextPath = safeAuthNextPath(
    searchParams.get("next"),
    checkoutState === "cancelled" ? "/settings?tab=billing" : "/post-login",
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const passwordMeetsPolicy =
    password.length > 0 && password.length <= AUTH_PASSWORD_MAX_LENGTH;
  const canSubmit =
    isAuthEmailLengthValid(email) && isValidEmail(email) && passwordMeetsPolicy;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || loading) return;
    setError("");
    setLoading(true);
    try {
      const result = await signIn("credentials", {
        email: email.trim().toLowerCase(),
        password,
        redirect: false,
      });
      if (result?.error) {
        setError(loginErrorMessage(result.error));
      } else if (result?.ok) {
        router.push(nextPath);
        router.refresh();
      } else {
        setError(t.auth.serviceUnavailable);
      }
    } catch {
      setError(t.auth.serviceUnavailable);
    } finally {
      setLoading(false);
    }
  }

  return (
    <main
      id="main-content"
      className="flex min-h-screen items-center justify-center bg-surface p-4"
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-8 shadow-elevated">
        <div className="flex justify-end mb-2">
          <LanguageSwitcher variant="minimal" />
        </div>
        <div className="mb-6 text-center">
          <span
            className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-primary-foreground"
            aria-hidden="true"
          >
            <PawMark className="h-6 w-6" />
          </span>
          <h1 className="font-heading text-2xl font-bold text-foreground">
            {t.auth.signInTitle}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t.auth.signInSubtitle}
          </p>
        </div>
        {(checkoutState === "success" || checkoutState === "cancelled") && (
          <div
            role="status"
            className="mb-6 rounded-md border border-primary/20 bg-primary/5 p-4 text-sm leading-6"
          >
            {checkoutState === "success"
              ? t.auth.checkoutSuccess
              : t.auth.checkoutCancelled}
          </div>
        )}
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
            >
              {error}
            </div>
          )}
          <div>
            <label
              htmlFor="email"
              className="mb-1.5 block text-sm font-medium text-foreground"
            >
              {t.auth.email}
            </label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              maxLength={AUTH_EMAIL_MAX_LENGTH}
              className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              placeholder={t.auth.emailPlaceholder}
              dir="ltr"
              autoComplete="email"
            />
          </div>
          <div>
            <label
              htmlFor="password"
              className="mb-1.5 block text-sm font-medium text-foreground"
            >
              {t.auth.password}
            </label>
            <div className="relative">
              <input
                id="password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                maxLength={AUTH_PASSWORD_MAX_LENGTH}
                className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 pe-10 text-sm ring-offset-background placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                placeholder={t.auth.passwordPlaceholder}
                autoComplete="current-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={
                  showPassword
                    ? isAr
                      ? "إخفاء كلمة المرور"
                      : "Hide password"
                    : isAr
                      ? "إظهار كلمة المرور"
                      : "Show password"
                }
                aria-pressed={showPassword}
                className="absolute end-2 top-1/2 -translate-y-1/2 rounded-sm p-1.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
          <button
            type="submit"
            disabled={!canSubmit || loading}
            className="min-h-11 w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {loading ? t.auth.signingIn : t.auth.signInButton}
          </button>
        </form>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          <Link
            href="/forgot-password"
            className="text-primary hover:underline"
          >
            {t.auth.forgotPassword}
          </Link>
        </p>
        <p className="mt-2 text-center text-sm text-muted-foreground">
          {t.auth.dontHaveAccount}{" "}
          <Link
            href={
              nextPath === "/post-login"
                ? "/register"
                : `/register?next=${encodeURIComponent(nextPath)}`
            }
            className="text-primary hover:underline"
          >
            {t.auth.registerPractice}
          </Link>
        </p>
      </div>
    </main>
  );
}

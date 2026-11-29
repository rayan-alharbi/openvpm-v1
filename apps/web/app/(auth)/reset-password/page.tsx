"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import {
  AUTH_PASSWORD_MAX_LENGTH,
  AUTH_PASSWORD_MIN_LENGTH,
} from "@/lib/auth-password-policy";
import { useTranslation } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/layout/language-switcher";

function ResetPasswordInner() {
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(false);

  const reset = trpc.auth.resetPassword.useMutation({
    onSuccess: () => setDone(true),
    onError: (err) =>
      toast.error(
        isAr
          ? "تعذّر إعادة تعيين كلمة المرور. قد يكون الرابط منتهي الصلاحية."
          : err.message,
      ),
  });
  const passwordMeetsPolicy =
    password.length >= AUTH_PASSWORD_MIN_LENGTH &&
    password.length <= AUTH_PASSWORD_MAX_LENGTH;
  // A typo in a single unconfirmed field would lock the user out again.
  const canSubmit = passwordMeetsPolicy && password === confirm;
  const passwordsMismatch = confirm.length > 0 && password !== confirm;
  const mismatchMessage = isAr
    ? "كلمتا المرور غير متطابقتين."
    : "Passwords don't match";
  const passwordHint = isAr
    ? `استخدم من ${AUTH_PASSWORD_MIN_LENGTH} إلى ${AUTH_PASSWORD_MAX_LENGTH} حرفًا.`
    : `Use ${AUTH_PASSWORD_MIN_LENGTH}-${AUTH_PASSWORD_MAX_LENGTH} characters.`;

  return (
    <main
      id="main-content"
      className="flex min-h-screen items-center justify-center bg-surface p-4"
    >
      <div className="w-full max-w-sm rounded-lg border border-border bg-card p-8">
        <div className="flex justify-end mb-2">
          <LanguageSwitcher variant="minimal" />
        </div>
        <div className="mb-6 text-center">
          <h1 className="font-heading text-2xl font-bold text-foreground">
            {t.auth.resetPasswordTitle}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t.auth.chooseNewPassword}
          </p>
        </div>

        {done ? (
          <div className="text-center" role="status">
            <p className="text-sm text-foreground">{t.auth.passwordResetDone}</p>
            <Link
              href="/login"
              className="mt-6 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              {t.auth.signInButton}
            </Link>
          </div>
        ) : !token ? (
          <p className="text-center text-sm text-destructive" role="alert">
            {t.auth.invalidResetLink}
          </p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!passwordMeetsPolicy) {
                toast.error(passwordHint);
                return;
              }
              if (password !== confirm) {
                toast.error(mismatchMessage);
                return;
              }
              reset.mutate({ token, password });
            }}
            className="space-y-4"
          >
            <div>
              <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-foreground">
                {t.auth.newPassword}
              </label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={AUTH_PASSWORD_MIN_LENGTH}
                maxLength={AUTH_PASSWORD_MAX_LENGTH}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                autoComplete="new-password"
                aria-describedby="password-hint"
                aria-invalid={password.length > 0 && !passwordMeetsPolicy}
                autoFocus
              />
              <p
                id="password-hint"
                className={`mt-1.5 text-xs ${
                  password.length > 0 && !passwordMeetsPolicy
                    ? "text-destructive"
                    : "text-muted-foreground"
                }`}
              >
                {passwordHint}
              </p>
            </div>
            <div>
              <label htmlFor="confirm" className="mb-1.5 block text-sm font-medium text-foreground">
                {isAr ? "تأكيد كلمة المرور" : "Confirm password"}
              </label>
              <input
                id="confirm"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
                minLength={AUTH_PASSWORD_MIN_LENGTH}
                maxLength={AUTH_PASSWORD_MAX_LENGTH}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                placeholder={isAr ? "أعد إدخال كلمة المرور" : "Re-enter your password"}
                autoComplete="new-password"
                aria-invalid={passwordsMismatch}
                aria-describedby={passwordsMismatch ? "confirm-error" : undefined}
              />
              {passwordsMismatch ? (
                <p id="confirm-error" className="mt-1.5 text-xs text-destructive">
                  {mismatchMessage}
                </p>
              ) : null}
            </div>
            <button
              type="submit"
              disabled={!canSubmit || reset.isPending}
              className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {reset.isPending ? t.auth.resettingPassword : t.actions.confirm}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordInner />
    </Suspense>
  );
}

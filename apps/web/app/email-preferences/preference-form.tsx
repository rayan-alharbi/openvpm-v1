"use client";

import { useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useOptionalLocale } from "@/lib/i18n";

type State = "ready" | "saving" | "saved" | "error";

export function EmailPreferenceForm({ token }: { token: string }) {
  const isAr = useOptionalLocale() === "ar";
  const [state, setState] = useState<State>(token ? "ready" : "error");
  // Store which error happened, not its text, so switching language on this
  // page re-renders the message in the new language.
  const [error, setError] = useState<"" | "invalid" | "save">(
    token ? "" : "invalid",
  );
  const [serverError, setServerError] = useState<string | null>(null);
  const saveFailed = isAr
    ? "تعذّر حفظ هذا التفضيل. حاول مرة أخرى."
    : "We could not save that preference. Try again.";
  const errorText =
    error === "invalid"
      ? isAr
        ? "رابط تفضيلات البريد هذا غير صالح أو غير مكتمل."
        : "This email preference link is invalid or incomplete."
      : error === "save"
        ? !isAr && serverError
          ? serverError
          : saveFailed
        : "";

  async function unsubscribe() {
    if (state === "saving") return;
    setState("saving");
    setError("");
    setServerError(null);
    try {
      const response = await fetch(
        `/api/email-preferences/unsubscribe?token=${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "List-Unsubscribe=One-Click",
        },
      );
      // A non-JSON error page must not surface as "Unexpected token <".
      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setServerError(result.error ?? null);
        throw new Error(result.error ?? "save failed");
      }
      setState("saved");
    } catch {
      setError("save");
      setState("error");
    }
  }

  if (state === "saved") {
    return (
      <div
        className="mt-6 flex gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-900"
        role="status"
      >
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div>
          <p className="text-sm font-medium">
            {isAr ? "تم حفظ التفضيل" : "Preference saved"}
          </p>
          <p className="mt-1 text-xs leading-5">
            {isAr
              ? "تم إيقاف رسائل OpenVPM الاختيارية. لم يتطلب ذلك تسجيل دخول أو مكالمة مبيعات."
              : "Optional OpenVPM emails are now off. No sign-in or sales call was required."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-6 space-y-3">
      <Button
        type="button"
        onClick={unsubscribe}
        disabled={!token || state === "saving"}
        className="w-full"
      >
        {state === "saving" ? (
          <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />
        ) : null}
        {isAr ? "إيقاف الرسائل الاختيارية" : "Turn off optional emails"}
      </Button>
      {errorText ? (
        <p className="text-sm text-destructive" role="alert">
          {errorText}
        </p>
      ) : (
        <p className="text-center text-xs text-muted-foreground">
          {isAr ? "فوري، دون الحاجة لتسجيل الدخول." : "Immediate, no sign-in required."}
        </p>
      )}
    </div>
  );
}

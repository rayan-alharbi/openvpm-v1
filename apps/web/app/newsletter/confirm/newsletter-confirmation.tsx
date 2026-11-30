"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useOptionalLocale } from "@/lib/i18n";

export function NewsletterConfirmation() {
  const isAr = useOptionalLocale() === "ar";
  const tr = (en: string, ar: string) => (isAr ? ar : en);
  const [token, setToken] = useState<string | null>(null);
  const activeToken = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<"idle" | "sending" | "confirmed">("idle");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    function readLink() {
      // A second email link may open as a same-page fragment navigation.
      // Do not erase an already loaded token when Strict Mode repeats the effect.
      if (window.location.hash) {
        const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
        activeToken.current = value;
        setToken(value);
        setState("idle"); setError(null);
        window.history.replaceState(null, "", window.location.pathname);
      }
      setReady(true);
    }
    readLink();
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, []);
  async function confirm() {
    if (!token || state === "sending") return;
    setState("sending"); setError(null);
    try {
      const response = await fetch("/api/growth/newsletter/confirm", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      // Gateway errors return HTML; keep the friendly message instead of a parser error.
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (activeToken.current !== token) return;
      if (!response.ok) {
        // Server errors are English; the Arabic page shows its own wording.
        throw new Error(
          isAr
            ? "تعذّر تأكيد بريدك الإلكتروني. حاول مرة أخرى."
            : result.error || "Please try again.",
        );
      }
      setState("confirmed"); setToken(null); activeToken.current = null;
    } catch (e) {
      if (activeToken.current !== token) return;
      setError(
        isAr
          ? "تعذّر تأكيد بريدك الإلكتروني. تحقّق من اتصالك وحاول مرة أخرى."
          : e instanceof Error
            ? e.message
            : "We couldn't confirm your email. Please try again.",
      );
      setState("idle");
    }
  }
  return <main id="main-content" className="flex min-h-screen items-center justify-center bg-muted/30 p-6">
    <section className="w-full max-w-md space-y-5 rounded-2xl border bg-background p-7 shadow-sm">
      <p className="text-sm font-semibold text-primary">OpenVPM</p>
      <h1 className="text-2xl font-semibold tracking-tight">{state === "confirmed" ? tr("You're on the list.", "تم تسجيلك في القائمة.") : tr("Want to hear from OpenVPM?", "هل تودّ أن تصلك أخبار OpenVPM؟")}</h1>
      {state === "confirmed" ? <>
        <p role="status" className="text-muted-foreground">{tr("Your subscription is confirmed. Existing email preferences still apply, and you can unsubscribe from any email.", "تم تأكيد اشتراكك. تبقى تفضيلات بريدك الحالية سارية، ويمكنك إلغاء الاشتراك من أي رسالة.")}</p>
        <a className="inline-flex rounded-md bg-primary px-4 py-3 font-medium text-primary-foreground" href="https://demo.openvpm.com/login">{tr("Explore the demo", "استكشف العرض التجريبي")}</a>
        <p><Link className="text-sm underline underline-offset-4" href="/clinic-fit">{tr("Check your clinic's fit", "تحقّق من ملاءمة النظام لعيادتك")}</Link></p>
      </> : <>
        <p className="text-muted-foreground">{tr("Confirm for three short getting-started notes, then occasional product updates. Unsubscribe anytime.", "أكّد لتصلك ثلاث رسائل قصيرة للبدء، ثم تحديثات متفرقة عن المنتج. يمكنك إلغاء الاشتراك في أي وقت.")}</p>
        {!ready ? <p role="status">{tr("Loading your link…", "جارٍ تحميل الرابط…")}</p> : !token ? <p role="alert">{tr("Open the confirmation link from your email. If it has expired, request a new one from the ", "افتح رابط التأكيد من بريدك الإلكتروني. إن انتهت صلاحيته، فاطلب رابطًا جديدًا من ")}<a className="underline" href="https://openvpm.com/updates">{tr("Updates page", "صفحة التحديثات")}</a>.</p> :
          <button type="button" onClick={confirm} disabled={state === "sending"} className="w-full rounded-md bg-primary px-4 py-3 font-medium text-primary-foreground disabled:opacity-50">{state === "sending" ? tr("Confirming…", "جارٍ التأكيد…") : tr("Confirm subscription", "تأكيد الاشتراك")}</button>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <p className="text-sm text-muted-foreground">{tr("Didn't request these updates? You can close this page.", "لم تطلب هذه التحديثات؟ يمكنك إغلاق هذه الصفحة.")}</p>
      </>}
    </section>
  </main>;
}

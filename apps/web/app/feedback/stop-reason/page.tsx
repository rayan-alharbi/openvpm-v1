import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { LOCALE_COOKIE_NAME } from "@/lib/i18n/locale";
import { BrandBadge } from "@/components/brand/paw-mark";
import { openvpmBrand } from "@openpims/email";
import {
  isStopReason,
  STOP_REASON_LABELS,
  STOP_REASON_NOTE_MAX_LENGTH,
  STOP_REASONS,
  type StopReason,
} from "@/lib/growth/checkout-recovery";
import { verifyStopReasonToken } from "@/lib/growth/stop-reason-token";

export const metadata: Metadata = {
  title: "What got in the way? - OpenVPM",
  robots: { index: false, follow: false },
};

const FOLLOW_UP: Record<StopReason, string> = {
  card: "Your workspace is still saved. We'll reach out personally about getting you started.",
  price: "We'll reach out personally to talk through pricing for a clinic your size.",
  timing: "No pressure. Your workspace stays saved, and we won't send more setup reminders.",
  missing_feature: "We'll reach out personally to learn what you need and whether it's on the way.",
  self_host: "OpenVPM is open source, so you can run it yourself. The setup guide is in the repository README.",
  other: "We'll read your note and reach out personally.",
};

const FOLLOW_UP_AR: Record<StopReason, string> = {
  card: "مساحة عملك ما زالت محفوظة. سنتواصل معك شخصيًا لمساعدتك على البدء.",
  price: "سنتواصل معك شخصيًا لمناقشة الأسعار المناسبة لحجم عيادتك.",
  timing: "لا داعي للعجلة. مساحة عملك تبقى محفوظة، ولن نرسل مزيدًا من تذكيرات الإعداد.",
  missing_feature: "سنتواصل معك شخصيًا لنعرف ما تحتاجه وهل هو ضمن خططنا القادمة.",
  self_host: "OpenVPM مفتوح المصدر، ويمكنك تشغيله بنفسك. دليل الإعداد موجود في ملف README في المستودع.",
  other: "سنقرأ ملاحظتك ونتواصل معك شخصيًا.",
};

const STOP_REASON_LABELS_AR: Record<StopReason, string> = {
  card: "لم أرغب في إدخال بطاقة بعد",
  price: "السعر لا يناسبنا",
  timing: "الوقت غير مناسب",
  missing_feature: "ينقصه شيء نحتاجه",
  self_host: "نفضّل الاستضافة الذاتية",
  other: "سبب آخر",
};

function param(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/**
 * Landing page for the one-click answers in recovery email. Opening the link
 * only preselects an answer; saving takes a deliberate submit so link
 * scanners that prefetch every URL never record a reason.
 */
export default async function StopReasonPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = param(params.token);
  const preselected = param(params.reason);
  const saved = param(params.saved);
  const valid = verifyStopReasonToken(token) != null;
  const supportEmail = openvpmBrand().supportEmail;
  // Server-rendered page: follow the UI language cookie the root layout uses.
  const isAr = (await cookies()).get(LOCALE_COOKIE_NAME)?.value === "ar";

  return (
    <main
      id="main-content"
      className="flex min-h-screen items-center justify-center bg-surface px-4 py-12"
    >
      <div className="w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2.5 text-foreground"
        >
          <BrandBadge className="h-9 w-9 rounded-xl" pawClassName="h-5 w-5" />
          <span className="font-heading text-lg font-semibold tracking-tight">
            OpenVPM
          </span>
        </Link>

        {!valid ? (
          <div className="mt-8 space-y-3">
            <h1 className="font-heading text-2xl font-semibold">
              {isAr ? "انتهت صلاحية هذا الرابط" : "This link has expired"}
            </h1>
            <p className="text-sm leading-6 text-muted-foreground">
              {isAr
                ? "لا يزال بإمكانك إخبارنا بما أعاقك بالكتابة إلى "
                : "You can still tell us what got in the way by writing to "}
              <a className="underline" href={`mailto:${supportEmail}`}>
                {supportEmail}
              </a>
              .
            </p>
          </div>
        ) : isStopReason(saved) ? (
          <div className="mt-8 space-y-3">
            <h1 className="font-heading text-2xl font-semibold">
              {isAr ? "شكرًا لك، هذا يساعدنا" : "Thank you, that helps"}
            </h1>
            <p className="text-sm leading-6 text-muted-foreground">
              {(isAr ? FOLLOW_UP_AR : FOLLOW_UP)[saved]}
            </p>
            {saved === "self_host" ? (
              <a
                className="inline-block text-sm font-medium underline"
                href="https://github.com/evangauer/openvpm"
              >
                {isAr ? "OpenVPM على GitHub" : "OpenVPM on GitHub"}
              </a>
            ) : null}
          </div>
        ) : (
          <form
            method="post"
            action="/api/growth/stop-reason"
            className="mt-8 space-y-5"
          >
            <div className="space-y-2">
              <h1 className="font-heading text-2xl font-semibold">
                {isAr ? "ما الذي أعاقك؟" : "What got in the way?"}
              </h1>
              <p className="text-sm leading-6 text-muted-foreground">
                {isAr
                  ? "تصل إجابتك مباشرة إلى فريق OpenVPM، وسيتابع معك أحد أفراده."
                  : "Your answer goes straight to the OpenVPM team, and a person will follow up."}
              </p>
            </div>
            <input type="hidden" name="token" value={token} />
            <fieldset className="space-y-2">
              <legend className="sr-only">{isAr ? "السبب" : "Reason"}</legend>
              {STOP_REASONS.map((reason) => (
                <label
                  key={reason}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2.5 text-sm hover:bg-muted/40 has-[:checked]:border-primary"
                >
                  <input
                    type="radio"
                    name="reason"
                    value={reason}
                    required
                    defaultChecked={reason === preselected}
                  />
                  {isAr ? STOP_REASON_LABELS_AR[reason] : STOP_REASON_LABELS[reason]}
                </label>
              ))}
            </fieldset>
            <label className="block space-y-1.5 text-sm">
              <span className="text-muted-foreground">
                {isAr
                  ? "هل هناك ما تودّ إخبارنا به أيضًا؟ (اختياري)"
                  : "Anything else we should know? (optional)"}
              </span>
              <textarea
                name="note"
                rows={3}
                maxLength={STOP_REASON_NOTE_MAX_LENGTH}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            </label>
            <button
              type="submit"
              className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
            >
              {isAr ? "إرسال" : "Send"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

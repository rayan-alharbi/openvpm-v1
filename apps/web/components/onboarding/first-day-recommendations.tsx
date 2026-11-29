"use client";

import {
  CalendarCheck2,
  Check,
  CreditCard,
  Globe2,
  PawPrint,
  ReceiptText,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n";
import type { FirstGoal } from "@/lib/onboarding/clinic-profile";

type Recommendation = {
  title: string;
  body: string;
  pictureLabel: string;
  rowLabel: string;
};

type RecommendationTone = "primary" | "violet" | "coral";

const RECOMMENDATION_TONES: Record<
  RecommendationTone,
  { picture: string; tag: string }
> = {
  primary: {
    picture: "from-emerald-50 to-teal-50",
    tag: "bg-primary/10 text-primary",
  },
  violet: {
    picture: "from-violet-50 to-sky-50",
    tag: "bg-violet-100 text-violet-700",
  },
  coral: {
    picture: "from-orange-50 to-rose-50",
    tag: "bg-orange-100 text-orange-700",
  },
};

const FIRST_GOAL_RECOMMENDATIONS: Record<FirstGoal, Recommendation> = {
  run_visit: {
    title: "Run one real visit",
    body: "Add one owner and pet, then work from check-in through the client handoff.",
    pictureLabel: "Your clinic day",
    rowLabel: "New patient",
  },
  import_records: {
    title: "Plan a safe first import",
    body: "Inventory an export and review one representative chart before anything goes live.",
    pictureLabel: "Migration preview",
    rowLabel: "Review one chart",
  },
  start_fresh: {
    title: "Build your first real visit",
    body: "Set your clinic basics, add one owner and pet, then book the first appointment.",
    pictureLabel: "Your clinic day",
    rowLabel: "First appointment",
  },
  explore_sample: {
    title: "Explore a ready-made clinic",
    body: "Open a sample schedule and patient timeline without using real clinic data.",
    pictureLabel: "Sample clinic",
    rowLabel: "Guided visit",
  },
  self_host: {
    title: "Review the self-hosted path",
    body: "Confirm deployment and data-ownership controls before moving any live work.",
    pictureLabel: "Self-hosted setup",
    rowLabel: "Deployment plan",
  },
};

const FIRST_GOAL_RECOMMENDATIONS_AR: Record<FirstGoal, Recommendation> = {
  run_visit: {
    title: "أجرِ زيارة حقيقية واحدة",
    body: "أضف مالكًا وحيوانًا واحدًا، ثم تابع من تسجيل الوصول حتى تسليم الملخص للعميل.",
    pictureLabel: "يوم عيادتك",
    rowLabel: "مريض جديد",
  },
  import_records: {
    title: "خطّط لأول عملية استيراد آمنة",
    body: "راجع محتويات ملف التصدير وافحص ملفًا طبيًا نموذجيًا قبل أن يصبح أي شيء فعليًا.",
    pictureLabel: "معاينة النقل",
    rowLabel: "مراجعة ملف واحد",
  },
  start_fresh: {
    title: "جهّز أول زيارة حقيقية",
    body: "اضبط بيانات العيادة الأساسية، وأضف مالكًا وحيوانًا، ثم احجز أول موعد.",
    pictureLabel: "يوم عيادتك",
    rowLabel: "أول موعد",
  },
  explore_sample: {
    title: "استكشف عيادة جاهزة",
    body: "افتح جدول مواعيد تجريبيًا وسجلًا زمنيًا لمريض دون استخدام بيانات عيادة حقيقية.",
    pictureLabel: "عيادة تجريبية",
    rowLabel: "زيارة موجّهة",
  },
  self_host: {
    title: "راجع مسار الاستضافة الذاتية",
    body: "تأكّد من ضوابط النشر وملكية البيانات قبل نقل أي عمل فعلي.",
    pictureLabel: "إعداد الاستضافة الذاتية",
    rowLabel: "خطة النشر",
  },
};

function RecommendationCard({
  title,
  body,
  tag,
  tone,
  tilt,
  children,
}: {
  title: string;
  body: string;
  tag: string;
  tone: RecommendationTone;
  tilt: string;
  children: React.ReactNode;
}) {
  const palette = RECOMMENDATION_TONES[tone];
  return (
    <li
      className={cn(
        "group flex min-h-[292px] min-w-0 flex-col rounded-sm bg-white p-3 pb-5 shadow-[0_18px_40px_-24px_rgba(15,23,42,0.55)] ring-1 ring-black/5",
        "transition duration-300 ease-out hover:z-10 hover:-translate-y-1.5 hover:rotate-0 hover:shadow-xl",
        "motion-reduce:transform-none motion-reduce:transition-none",
        tilt,
      )}
    >
      <div
        className={cn(
          "flex min-h-36 flex-col justify-between overflow-hidden rounded-[3px] bg-gradient-to-br p-4",
          palette.picture,
        )}
      >
        {children}
      </div>
      <h4 className="mt-3 font-heading text-base font-semibold leading-snug text-slate-950">
        {title}
      </h4>
      <p className="mt-1 text-xs leading-5 text-slate-600">{body}</p>
      <span
        className={cn(
          "mt-3 w-fit rounded-full px-2.5 py-1 text-[10px] font-semibold",
          palette.tag,
        )}
      >
        {tag}
      </span>
    </li>
  );
}

export function FirstDayRecommendations({
  hasImportedData = false,
  primaryGoal = "run_visit",
}: {
  hasImportedData?: boolean;
  primaryGoal?: FirstGoal;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const primaryRecommendation: Recommendation = hasImportedData
    ? isAr
      ? {
          title: "احجز موعدًا حقيقيًا واحدًا",
          body: "اختر مريضًا من السجلات التي راجعتها وأضف زيارة واحدة إلى الجدول.",
          pictureLabel: "يوم عيادتك",
          rowLabel: "أول زيارة",
        }
      : {
          title: "Book one real appointment",
          body: "Choose a patient from your reviewed records and put one visit on the schedule.",
          pictureLabel: "Your clinic day",
          rowLabel: "First visit",
        }
    : (isAr ? FIRST_GOAL_RECOMMENDATIONS_AR : FIRST_GOAL_RECOMMENDATIONS)[
        primaryGoal
      ];

  return (
    <section
      aria-label={
        isAr ? "توصيات يومك الأول" : "Your first-day recommendations"
      }
    >
      <ul className="grid gap-6 sm:grid-cols-3 sm:gap-5">
        <RecommendationCard
          title={primaryRecommendation.title}
          body={primaryRecommendation.body}
          tag={isAr ? "أفضل خطوة تالية" : "Best next step"}
          tone="primary"
          tilt="sm:-rotate-1"
        >
          <span className="flex items-center gap-2 text-xs font-semibold text-primary">
            <CalendarCheck2 className="h-4 w-4" aria-hidden="true" />
            {primaryRecommendation.pictureLabel}
          </span>
          <div className="space-y-2">
            <div className="flex items-center gap-2 rounded-lg bg-white/90 px-3 py-2 text-xs text-slate-700 shadow-sm">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <PawPrint className="h-3.5 w-3.5" />
              </span>
              <span>{primaryRecommendation.rowLabel}</span>
              <Check className="ms-auto h-3.5 w-3.5 text-primary" aria-hidden="true" />
            </div>
          </div>
        </RecommendationCard>

        <RecommendationCard
          title={isAr ? "سهّل تحصيل المدفوعات" : "Make getting paid easy"}
          body={
            isAr
              ? "أرسل فاتورة إلكترونية ودع العملاء يدفعون بالبطاقة من رابطهم الخاص."
              : "Send an online invoice and let clients pay by card from their private link."
          }
          tag={isAr ? "تحصيل أسرع" : "Get paid faster"}
          tone="violet"
          tilt="sm:rotate-1"
        >
          <span className="flex items-center gap-2 text-xs font-semibold text-violet-700">
            <ReceiptText className="h-4 w-4" aria-hidden="true" />{" "}
            {isAr ? "فوترة العملاء" : "Client billing"}
          </span>
          <div className="rounded-lg bg-white/90 px-3 py-2.5 shadow-sm">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>{isAr ? "إجمالي الفاتورة" : "Invoice total"}</span>
              <span className="font-semibold text-slate-900" dir="ltr">
                {isAr ? "250.00 ر.س" : "$68.00"}
              </span>
            </div>
            <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-violet-700">
              <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />{" "}
              {isAr ? "ادفع بأمان عبر الإنترنت" : "Pay securely online"}
            </div>
          </div>
        </RecommendationCard>

        <RecommendationCard
          title={isAr ? "مكان واحد بسيط لعملائك" : "Give clients one simple place"}
          body={
            isAr
              ? "شارك الزيارات وسجل التطعيمات والفواتير عبر بوابة عملاء خاصة."
              : "Share visits, vaccine history, and bills through a private client portal."
          }
          tag={isAr ? "مكالمات استفسار أقل" : "Fewer status calls"}
          tone="coral"
          tilt="sm:-rotate-1"
        >
          <span className="flex items-center gap-2 text-xs font-semibold text-orange-700">
            <Globe2 className="h-4 w-4" aria-hidden="true" />{" "}
            {isAr ? "بوابة العملاء" : "Client portal"}
          </span>
          <div className="flex items-center gap-2 rounded-lg bg-white/90 px-3 py-2.5 shadow-sm">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-orange-100 text-orange-700">
              <PawPrint className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900">
                {isAr ? "كل شيء في رابط واحد" : "Everything in one link"}
              </p>
              <p className="text-[10px] text-slate-500">
                {isAr ? "الزيارات · التطعيمات · الفواتير" : "Visits · Vaccines · Bills"}
              </p>
            </div>
          </div>
        </RecommendationCard>
      </ul>
    </section>
  );
}

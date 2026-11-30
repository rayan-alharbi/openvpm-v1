"use client";

import { CalendarPlus, ClipboardList, Globe, PawPrint } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

function useIsAr(): boolean {
  return useTranslation().locale === "ar";
}

/**
 * Static faux-UI Polaroid images: tiny mock scenes of the real product
 * doing the thing, tinted through the primary token so every clinic sees
 * them in its own brand color. Concrete beats abstract for this audience:
 * "here is literally what you'll see."
 */

/** Mini day sheet: today's schedule with a live visit and a checked-in pet. */
export function DayVignette() {
  const isAr = useIsAr();
  return (
    <div
      className="vignette-stagger flex h-full w-full flex-col justify-center gap-1.5 bg-gradient-to-br from-orange-50 to-violet-50 p-3"
      aria-label={
        isAr
          ? "مثال: مواعيد اليوم مع تسجيل وصول بسكوت الساعة 9:00"
          : "Example: today's schedule with Biscuit checked in at 9:00"
      }
    >
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        <ClipboardList className="h-3 w-3" aria-hidden="true" />
        {isAr ? "اليوم" : "Today"}
      </div>
      <div className="flex items-center gap-2">
        <span className="w-8 text-end text-[10px] tabular-nums text-muted-foreground">
          9:00
        </span>
        <span className="flex flex-1 items-center gap-1.5 rounded-md bg-primary/15 px-2 py-1 text-xs font-medium text-primary">
          <PawPrint className="h-3 w-3" aria-hidden="true" />
          {isAr ? "بسكوت · فحص دوري" : "Biscuit · Wellness"}
          <span className="ms-auto rounded-full bg-white px-1.5 py-0.5 text-[9px] font-semibold text-primary shadow-sm">
            {isAr ? "وصل" : "Here"}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-8 text-end text-[10px] tabular-nums text-muted-foreground">
          11:30
        </span>
        <span className="flex-1 rounded-md bg-white px-2 py-1 text-xs text-foreground shadow-sm">
          {isAr ? "لونا · تطعيمات" : "Luna · Vaccines"}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-8 text-end text-[10px] tabular-nums text-muted-foreground">
          14:00
        </span>
        <span className="flex-1 rounded-md border border-dashed border-border bg-white/60 px-2 py-1 text-xs text-muted-foreground">
          {isAr ? "موعد متاح" : "Open slot"}
        </span>
      </div>
    </div>
  );
}

/** Mini portal: what a pet parent sees from their private link. */
export function PortalVignette() {
  const isAr = useIsAr();
  return (
    <div
      className="vignette-stagger flex h-full w-full flex-col justify-center gap-2 bg-gradient-to-br from-pink-50 to-emerald-50 p-3"
      aria-label={
        isAr
          ? "مثال: بوابة صاحب الحيوان مع الزيارات والفواتير"
          : "Example: a pet parent's portal with visits and bills"
      }
    >
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-primary">
          <PawPrint className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="leading-tight">
          <p className="text-xs font-semibold">{isAr ? "بسكوت" : "Biscuit"}</p>
          <p className="text-[10px] text-muted-foreground">
            {isAr ? "بوابة سارة" : "Jordan\u2019s portal"}
          </p>
        </div>
        <Globe
          className="ms-auto h-3.5 w-3.5 text-muted-foreground"
          aria-hidden="true"
        />
      </div>
      <div className="flex gap-1.5">
        {(isAr
          ? ["الزيارات", "التطعيمات", "الفواتير"]
          : ["Visits", "Vaccines", "Bills"]
        ).map((tab, i) => (
          <span
            key={tab}
            className={
              i === 0
                ? "rounded-full bg-primary px-2 py-0.5 text-[10px] font-medium text-primary-foreground"
                : "rounded-full bg-white px-2 py-0.5 text-[10px] text-muted-foreground shadow-sm"
            }
          >
            {tab}
          </span>
        ))}
      </div>
      <div className="rounded-md bg-white px-2 py-1.5 text-[11px] leading-4 text-foreground shadow-sm">
        {isAr ? "الزيارة القادمة: الثلاثاء 9:00" : "Next visit: Tuesday 9:00"}
        <span className="mt-0.5 block text-[10px] text-muted-foreground">
          {isAr ? "اطلب زيارة جديدة في أي وقت" : "Request a new visit any time"}
        </span>
      </div>
    </div>
  );
}

/** Mini month calendar with a clinic event landed in it. */
export function CalendarVignette() {
  const isAr = useIsAr();
  const days = Array.from({ length: 28 }, (_, i) => i + 1);
  return (
    <div
      className="vignette-stagger flex h-full w-full flex-col justify-center gap-1.5 bg-gradient-to-br from-emerald-50 to-violet-50 p-3"
      aria-label={
        isAr
          ? "مثال: مواعيد العيادة داخل تطبيق التقويم الخاص بك"
          : "Example: the clinic schedule inside your own calendar app"
      }
    >
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        <CalendarPlus className="h-3 w-3" aria-hidden="true" />
        {isAr ? "تقويمك" : "Your calendar"}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {days.map((d) => (
          <span
            key={d}
            className={
              d === 10
                ? "flex h-4 items-center justify-center rounded-sm bg-primary text-[8px] font-semibold text-primary-foreground"
                : "flex h-4 items-center justify-center rounded-sm bg-white text-[8px] text-muted-foreground shadow-sm"
            }
          >
            {d}
          </span>
        ))}
      </div>
      <div className="flex items-center gap-1.5 rounded-md bg-white px-2 py-1 text-[10px] text-foreground shadow-sm">
        <span
          className="h-2 w-2 rounded-full bg-primary"
          aria-hidden="true"
        />
        {isAr ? "بسكوت · فحص دوري · 9:00" : "Biscuit · Wellness · 9:00"}
      </div>
    </div>
  );
}

"use client";

import React, { useState, useEffect, useId } from "react";
import {
  Users,
  AlertTriangle,
  Info,
  HelpCircle,
  Hash,
  Check,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { useTranslation } from "@/lib/i18n";

interface HeadCountCoveredCardProps {
  headCountCovered: number | null;
  onChangeHeadCount: (count: number | null) => void;
  herdSnapshotCount?: number | null;
  readOnly?: boolean;
  referenceMode?: "herd" | "individual";
}

type HeadCountSelectionType = "custom" | "zero" | "null";

export function HeadCountCoveredCard({
  headCountCovered,
  onChangeHeadCount,
  herdSnapshotCount,
  readOnly = false,
  referenceMode = "herd",
}: HeadCountCoveredCardProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const inputId = useId();
  const head = isAr ? "رأس" : "head";
  // Determine current mode
  const getInitialSelection = (): HeadCountSelectionType => {
    if (headCountCovered === null || headCountCovered === undefined) return "null";
    if (headCountCovered === 0) return "zero";
    return "custom";
  };

  const [selectionType, setSelectionType] =
    useState<HeadCountSelectionType>(getInitialSelection);
  // No arbitrary default: picking "specific count" used to save 10 heads
  // straight away. Start from the herd size when known, else empty.
  const [customValue, setCustomValue] = useState<string>(
    headCountCovered !== null && headCountCovered !== undefined
      ? String(headCountCovered)
      : ""
  );

  useEffect(() => {
    setSelectionType(getInitialSelection());
    if (headCountCovered !== null && headCountCovered !== undefined) {
      setCustomValue(String(headCountCovered));
    }
  }, [headCountCovered]);

  const handleSelectionChange = (type: HeadCountSelectionType) => {
    if (readOnly) return;
    setSelectionType(type);
    if (type === "null") {
      onChangeHeadCount(null);
    } else if (type === "zero") {
      onChangeHeadCount(0);
    } else {
      const parsed = parseInt(customValue, 10);
      if (!isNaN(parsed) && parsed >= 0) {
        onChangeHeadCount(parsed);
      } else if (herdSnapshotCount !== null && herdSnapshotCount !== undefined && herdSnapshotCount > 0) {
        setCustomValue(String(herdSnapshotCount));
        onChangeHeadCount(herdSnapshotCount);
      }
      // Otherwise wait for the vet to type the count.
    }
  };

  const handleCustomInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setCustomValue(raw);
    const parsed = parseInt(raw, 10);
    if (!isNaN(parsed) && parsed >= 0) {
      onChangeHeadCount(parsed);
    }
  };

  // Percentage calculation
  const totalHerd = herdSnapshotCount ?? null;
  const isCustomOrZero = headCountCovered !== null && headCountCovered !== undefined;
  const percentage =
    isCustomOrZero && totalHerd && totalHerd > 0
      ? Math.min(100, Math.round((headCountCovered / totalHerd) * 100))
      : null;

  const isExceeding =
    isCustomOrZero &&
    totalHerd !== null &&
    totalHerd !== undefined &&
    headCountCovered > totalHerd;

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-4">
      {/* Title & Domain Explanation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-border/60">
        <div>
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-primary" />
            <h3 className="text-base font-semibold text-foreground">
              {isAr ? "عدد الرؤوس المشمولة بالزيارة والفحص" : "Head count covered by the visit"}
            </h3>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isAr
              ? "تحديد دقيق لعدد الحيوانات المشمولة مع التمييز الصريح بين (غير محدد) و (0 رأس)"
              : "Record exactly how many animals were covered, distinguishing \"not counted\" from \"0 head\""}
          </p>
        </div>

        {/* Current Herd Size Badge */}
        {referenceMode === "herd" && totalHerd !== null && totalHerd !== undefined && (
          <div className="flex items-center gap-2 p-1.5 px-3 rounded-lg bg-muted text-xs text-foreground font-medium self-start sm:self-auto">
            <span className="text-muted-foreground">{isAr ? "إجمالي حجم القطيع:" : "Total herd size:"}</span>
            <span className="font-bold font-mono text-sm">{totalHerd} {head}</span>
          </div>
        )}
      </div>

      {/* Mode Buttons: Custom Count vs Zero vs Null */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        {/* 1. Custom Count */}
        <button
          type="button"
          disabled={readOnly}
          aria-pressed={selectionType === "custom"}
          onClick={() => handleSelectionChange("custom")}
          className={cn(
            "flex flex-col p-3 rounded-lg border text-start transition-all relative",
            selectionType === "custom"
              ? "bg-primary/5 border-primary ring-1 ring-primary/40 shadow-xs"
              : "bg-background border-border/70 hover:bg-muted/40",
            readOnly && "pointer-events-none opacity-80"
          )}
        >
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-bold text-foreground">
              {isAr ? "عدد محدد من الرؤوس" : "Specific head count"}
            </span>
            {selectionType === "custom" && (
              <Check className="h-4 w-4 text-primary" />
            )}
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            {isAr
              ? "تم فحص أو تحصين عدد معلوم محدد من القطيع"
              : "A known number of animals was examined or vaccinated"}
          </p>
        </button>

        {/* 2. Zero Heads */}
        <button
          type="button"
          disabled={readOnly}
          aria-pressed={selectionType === "zero"}
          onClick={() => handleSelectionChange("zero")}
          className={cn(
            "flex flex-col p-3 rounded-lg border text-start transition-all relative",
            selectionType === "zero"
              ? "bg-amber-50 border-amber-500 ring-1 ring-amber-500/40 shadow-xs"
              : "bg-background border-border/70 hover:bg-muted/40",
            readOnly && "pointer-events-none opacity-80"
          )}
        >
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-bold text-amber-900">
              {isAr ? "صفر رأس (0)" : "Zero head (0)"}
            </span>
            {selectionType === "zero" && (
              <Check className="h-4 w-4 text-amber-600" />
            )}
          </div>
          <p className="text-[11px] text-amber-800/80 leading-relaxed">
            {isAr
              ? "زيارة استقصائية دون تسجيل إصابات أو رؤوس معالجة"
              : "Survey visit with no cases or treated animals"}
          </p>
        </button>

        {/* 3. Null / Uncounted */}
        <button
          type="button"
          disabled={readOnly}
          aria-pressed={selectionType === "null"}
          onClick={() => handleSelectionChange("null")}
          className={cn(
            "flex flex-col p-3 rounded-lg border text-start transition-all relative",
            selectionType === "null"
              ? "bg-slate-100 border-slate-400 ring-1 ring-slate-400/40 shadow-xs"
              : "bg-background border-border/70 hover:bg-muted/40",
            readOnly && "pointer-events-none opacity-80"
          )}
        >
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-bold text-slate-800">
              {isAr ? "غير محدد (لم يُعد بعد)" : "Not counted yet"}
            </span>
            {selectionType === "null" && (
              <Check className="h-4 w-4 text-slate-700" />
            )}
          </div>
          <p className="text-[11px] text-slate-600 leading-relaxed">
            {isAr
              ? "قيد الجدولة أو التقدير الحقلي (قيمة null في النظام)"
              : "Pending scheduling or a field estimate (stored as null)"}
          </p>
        </button>
      </div>

      {/* Input or Status Indicator */}
      <div className="pt-2">
        {selectionType === "custom" && (
          <div className="space-y-3 p-3.5 rounded-lg bg-muted/30 border border-border/80">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <label htmlFor={inputId} className="text-xs font-semibold text-foreground">
                {isAr
                  ? "أدخل عدد الرؤوس المشمولة في هذه الزيارة:"
                  : "Enter the number of head covered in this visit:"}
              </label>

              <div className="flex items-center gap-2">
                {!readOnly && (
                  <button
                    type="button"
                    aria-label={isAr ? "إنقاص عدد الرؤوس" : "Decrease head count"}
                    onClick={() => {
                      const cur = parseInt(customValue, 10) || 0;
                      if (cur > 0) {
                        const next = cur - 1;
                        setCustomValue(String(next));
                        onChangeHeadCount(next);
                      }
                    }}
                    className="h-10 w-10 flex items-center justify-center rounded-lg border border-input bg-background hover:bg-accent font-bold text-lg"
                  >
                    -
                  </button>
                )}

                <div className="relative">
                  <input
                    id={inputId}
                    type="number"
                    min="0"
                    disabled={readOnly}
                    value={customValue}
                    onChange={handleCustomInputChange}
                    inputMode="numeric"
                    className="w-32 h-10 px-3 text-center text-base font-bold font-mono rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none"
                  />
                  <span className="absolute end-2 top-2.5 text-xs text-muted-foreground pointer-events-none">
                    {head}
                  </span>
                </div>

                {!readOnly && (
                  <button
                    type="button"
                    aria-label={isAr ? "زيادة عدد الرؤوس" : "Increase head count"}
                    onClick={() => {
                      const cur = parseInt(customValue, 10) || 0;
                      const next = cur + 1;
                      setCustomValue(String(next));
                      onChangeHeadCount(next);
                    }}
                    className="h-10 w-10 flex items-center justify-center rounded-lg border border-input bg-background hover:bg-accent font-bold text-lg"
                  >
                    +
                  </button>
                )}
              </div>
            </div>

            {/* Coverage comparison against total herd size */}
            {percentage !== null && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{isAr ? "نسبة التغطية من إجمالي القطيع:" : "Coverage of total herd:"}</span>
                  <span className="font-bold text-foreground font-mono">
                    {isAr
                      ? `${percentage}% (${headCountCovered} من أصل ${totalHerd} رأس)`
                      : `${percentage}% (${headCountCovered} of ${totalHerd} head)`}
                  </span>
                </div>
                <div className="h-2 w-full bg-muted rounded-full overflow-hidden">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all duration-300",
                      percentage > 80 ? "bg-emerald-600" : "bg-primary"
                    )}
                    style={{ width: `${Math.min(100, percentage)}%` }}
                  />
                </div>
              </div>
            )}

            {isExceeding && (
              <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                <span>
                  {isAr
                    ? `تنبيه: عدد الرؤوس المشمول (${headCountCovered}) يتجاوز إجمالي حجم القطيع المسجل (${totalHerd} رأس). يرجى التأكد من التعداد.`
                    : `Warning: the head count covered (${headCountCovered}) exceeds the recorded herd size (${totalHerd} head). Please double-check the count.`}
                </span>
              </div>
            )}
          </div>
        )}

        {selectionType === "zero" && (
          <div className="p-3.5 rounded-lg bg-amber-50/70 border border-amber-200 text-amber-900 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Info className="h-4 w-4 text-amber-600 shrink-0" />
              <span>
                {isAr ? (
                  <>
                    تم تسجيل عدد الرؤوس برقم <strong className="font-mono">0</strong> (صفر رأس) صراحةً، وموثق في السجل كقيمة صفرية محددة.
                  </>
                ) : (
                  <>
                    Head count explicitly recorded as <strong className="font-mono">0</strong>, stored as a definite zero.
                  </>
                )}
              </span>
            </div>
            <Badge variant="warning">0 {head}</Badge>
          </div>
        )}

        {selectionType === "null" && (
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-800 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <HelpCircle className="h-4 w-4 text-slate-500 shrink-0" />
              <span>
                {isAr ? (
                  <>
                    العدد غير محدد حالياً (قيمة <code className="font-mono bg-slate-200 px-1 rounded">null</code>) - يسمح بالجدولة وتحديث التعداد لاحقاً بعد وصول الطبيب الميداني.
                  </>
                ) : (
                  <>
                    Count not set yet (<code className="font-mono bg-slate-200 px-1 rounded">null</code>). The visit can be scheduled and the count updated once the vet is on site.
                  </>
                )}
              </span>
            </div>
            <Badge variant="outline" className="bg-background text-slate-700">
              {isAr ? "غير محدد (null)" : "Not set (null)"}
            </Badge>
          </div>
        )}
      </div>
    </div>
  );
}

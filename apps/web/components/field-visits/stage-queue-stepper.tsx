"use client";

import React from "react";
import { CheckCircle2, Circle, Clock, Play, AlertCircle, Ban } from "lucide-react";
import { FieldVisitStageStatus } from "./types";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useTranslation } from "@/lib/i18n";
import { formatRiyadhTime } from "./utils";

interface StageQueueStepperProps {
  currentStage: FieldVisitStageStatus;
  scheduledTime?: string | null;
  actualStartTime?: string | null;
  actualEndTime?: string | null;
  onStartVisit?: () => void;
  canTransition?: boolean;
}

const STAGES: {
  key: FieldVisitStageStatus;
  label: { ar: string; en: string };
  description: { ar: string; en: string };
  order: number;
}[] = [
  {
    key: "scheduled",
    label: { ar: "مجدولة", en: "Scheduled" },
    description: {
      ar: "موعد مؤكد بانتظار الانطلاق الميداني",
      en: "Confirmed appointment awaiting departure to the site",
    },
    order: 1,
  },
  {
    key: "in_progress",
    label: { ar: "جارية / قيد التنفيذ", en: "In progress" },
    description: {
      ar: "الطبيب في الموقع ويجري الفحص والخدمات",
      en: "The vet is on site performing exams and services",
    },
    order: 2,
  },
  {
    key: "completed",
    label: { ar: "مكتملة", en: "Completed" },
    description: {
      ar: "تم انتهاء العمل الميداني وإغلاق الإجراءات",
      en: "Field work finished and procedures closed",
    },
    order: 3,
  },
];

export function StageQueueStepper({
  currentStage,
  actualStartTime,
  actualEndTime,
  onStartVisit,
  canTransition = true,
}: StageQueueStepperProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const lang = isAr ? "ar" : "en";
  const isCancelled = currentStage === "cancelled";
  const currentStageObj = STAGES.find((s) => s.key === currentStage);
  const currentOrder = currentStageObj ? currentStageObj.order : 0;

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-border/60">
        <div className="flex items-center gap-2.5">
          <Clock className="h-5 w-5 text-primary" />
          <div>
            <h3 className="text-base font-semibold text-foreground">
              {isAr ? "مسار مراحل الزيارة الميدانية" : "Field visit stages"}
            </h3>
            <p className="text-xs text-muted-foreground">
              {isAr
                ? "متابعة تسلسل الزيارة من الجدولة حتى التنفيذ والإغلاق"
                : "Track the visit from scheduling through on-site work to closeout"}
            </p>
          </div>
        </div>

        {/* Action Button for Stage Transition */}
        {currentStage === "scheduled" && onStartVisit && canTransition && (
          <Button
            onClick={onStartVisit}
            size="sm"
            className="h-10 px-4 gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
          >
            <Play className="h-4 w-4 fill-white" />
            <span>{isAr ? "بدء الزيارة الآن (في الموقع)" : "Start visit now (on site)"}</span>
          </Button>
        )}

        {currentStage === "in_progress" && (
          <Badge variant="info" className="h-7 px-3 text-xs gap-1.5 animate-pulse">
            <span className="h-2 w-2 rounded-full bg-teal-500 inline-block" />
            <span>{isAr ? "الزيارة جارية حالياً في الموقع" : "Visit in progress on site"}</span>
          </Badge>
        )}

        {currentStage === "completed" && (
          <Badge variant="success" className="h-7 px-3 text-xs gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            <span>{isAr ? "الزيارة مكتملة ميدانياً" : "Field visit completed"}</span>
          </Badge>
        )}

        {isCancelled && (
          <Badge variant="destructive" className="h-7 px-3 text-xs gap-1.5">
            <Ban className="h-3.5 w-3.5" />
            <span>{isAr ? "الزيارة ملغاة" : "Visit cancelled"}</span>
          </Badge>
        )}
      </div>

      {isCancelled ? (
        <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
          <span>
            {isAr
              ? "تم إلغاء هذه الزيارة الميدانية ولا يمكن إجراء عمليات عليها إلا بعد إعادة الفتح أو التفعيل من الإدارة."
              : "This field visit was cancelled. No changes can be made until an administrator reopens or reactivates it."}
          </span>
        </div>
      ) : (
        <ol
          aria-label={isAr ? "مراحل الزيارة" : "Visit stages"}
          className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3 relative"
        >
          {STAGES.map((stage, idx) => {
            const isCompleted = currentOrder > stage.order || currentStage === "completed";
            const isCurrent = currentStage === stage.key;
            const isPending = currentOrder < stage.order && !isCompleted;

            return (
              <li
                key={stage.key}
                aria-current={isCurrent ? "step" : undefined}
                className={cn(
                  "relative flex flex-col p-3.5 rounded-lg border transition-all",
                  isCurrent &&
                    "bg-primary/5 border-primary ring-1 ring-primary/30 shadow-sm",
                  isCompleted && !isCurrent && "bg-muted/40 border-border/80",
                  isPending && "bg-background border-dashed border-border/60 opacity-70"
                )}
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    {isCompleted ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                    ) : isCurrent ? (
                      <div className="relative flex h-5 w-5 items-center justify-center">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-30" />
                        <Circle className="h-5 w-5 text-primary fill-primary/20 shrink-0" />
                      </div>
                    ) : (
                      <Circle className="h-5 w-5 text-muted-foreground/60 shrink-0" />
                    )}
                    <span
                      className={cn(
                        "text-sm font-bold",
                        isCurrent && "text-primary",
                        isCompleted && !isCurrent && "text-foreground",
                        isPending && "text-muted-foreground"
                      )}
                    >
                      {stage.label[lang]}
                    </span>
                  </div>

                  <span className="text-xs font-semibold text-muted-foreground/80">
                    {isAr ? "مرحلة" : "Stage"} {idx + 1}
                  </span>
                </div>

                <p className="text-xs text-muted-foreground leading-relaxed">
                  {stage.description[lang]}
                </p>

                {/* Timestamps */}
                {stage.key === "in_progress" && actualStartTime && (
                  <div className="mt-2 text-[11px] font-mono text-muted-foreground pt-1.5 border-t border-border/40">
                    {isAr ? "بدأت:" : "Started:"} {formatRiyadhTime(actualStartTime, locale)}
                  </div>
                )}
                {stage.key === "completed" && actualEndTime && (
                  <div className="mt-2 text-[11px] font-mono text-muted-foreground pt-1.5 border-t border-border/40">
                    {isAr ? "اكتملت:" : "Completed:"} {formatRiyadhTime(actualEndTime, locale)}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

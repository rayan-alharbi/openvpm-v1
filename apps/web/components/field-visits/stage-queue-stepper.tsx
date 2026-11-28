"use client";

import React from "react";
import { CheckCircle2, Circle, Clock, Play, AlertCircle, Ban } from "lucide-react";
import { FieldVisitStageStatus } from "./types";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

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
  label: string;
  description: string;
  order: number;
}[] = [
  {
    key: "scheduled",
    label: "مجدولة",
    description: "موعد مؤكد بانتظار الانطلاق الميداني",
    order: 1,
  },
  {
    key: "in_progress",
    label: "جارية / قيد التنفيذ",
    description: "الطبيب في الموقع ويجري الفحص والخدمات",
    order: 2,
  },
  {
    key: "completed",
    label: "مكتملة",
    description: "تم انتهاء العمل الميداني وإغلاق الإجراءات",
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
              مسار مراحل الزيارة الميدانية
            </h3>
            <p className="text-xs text-muted-foreground">
              متابعة تسلسل الزيارة من الجدولة حتى التنفيذ والإغلاق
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
            <span>بدء الزيارة الآن (في الموقع)</span>
          </Button>
        )}

        {currentStage === "in_progress" && (
          <Badge variant="info" className="h-7 px-3 text-xs gap-1.5 animate-pulse">
            <span className="h-2 w-2 rounded-full bg-teal-500 inline-block" />
            <span>الزيارة جارية حالياً في الموقع</span>
          </Badge>
        )}

        {currentStage === "completed" && (
          <Badge variant="success" className="h-7 px-3 text-xs gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            <span>الزيارة مكتملة ميدانياً</span>
          </Badge>
        )}

        {isCancelled && (
          <Badge variant="destructive" className="h-7 px-3 text-xs gap-1.5">
            <Ban className="h-3.5 w-3.5" />
            <span>الزيارة ملغاة</span>
          </Badge>
        )}
      </div>

      {isCancelled ? (
        <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
          <span>تم إلغاء هذه الزيارة الميدانية ولا يمكن إجراء عمليات عليها إلا بعد إعادة الفتح أو التفعيل من الإدارة.</span>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3 relative">
          {STAGES.map((stage, idx) => {
            const isCompleted = currentOrder > stage.order || currentStage === "completed";
            const isCurrent = currentStage === stage.key;
            const isPending = currentOrder < stage.order && !isCompleted;

            return (
              <div
                key={stage.key}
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
                      {stage.label}
                    </span>
                  </div>

                  <span className="text-xs font-semibold text-muted-foreground/80">
                    مرحلة {idx + 1}
                  </span>
                </div>

                <p className="text-xs text-muted-foreground leading-relaxed">
                  {stage.description}
                </p>

                {/* Timestamps */}
                {stage.key === "in_progress" && actualStartTime && (
                  <div className="mt-2 text-[11px] font-mono text-muted-foreground pt-1.5 border-t border-border/40">
                    بدأت: {new Date(actualStartTime).toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })}
                  </div>
                )}
                {stage.key === "completed" && actualEndTime && (
                  <div className="mt-2 text-[11px] font-mono text-muted-foreground pt-1.5 border-t border-border/40">
                    اكتملت: {new Date(actualEndTime).toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

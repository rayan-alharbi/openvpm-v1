"use client";

import React from "react";
import { FileEdit, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";

export function SignedOffNotice({
  isAr,
  canAmend,
  onAmend,
}: {
  isAr: boolean;
  canAmend: boolean;
  onAmend: () => void;
}) {
  return (
    <div
      role="status"
      className="rounded-xl border border-warning/30 bg-warning-subtle p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-warning-subtle-foreground"
    >
      <p className="flex items-center gap-2">
        <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          {isAr
            ? "السجل السريري معتمد ومقفل: لا يمكن تعديل الملاحظات ونتائج الفحص وعدد الرؤوس وأرقام الحيوانات مباشرة."
            : "The clinical record is signed off: notes, findings, head count and animal IDs cannot be edited directly."}{" "}
          {canAmend
            ? isAr
              ? "لتصحيحه أضف ملحقاً مدققاً مع ذكر السبب."
              : "Correct it with an audited amendment and a reason."
            : isAr
              ? "اطلب من الطبيب البيطري أو المسؤول إضافة ملحق مدقق."
              : "Ask a veterinarian or administrator to add an amendment."}
        </span>
      </p>
      {canAmend && (
        <Button type="button" variant="outline" size="sm" onClick={onAmend} className="gap-1.5">
          <FileEdit className="h-3.5 w-3.5" aria-hidden="true" />
          {isAr ? "إضافة ملحق" : "Amend record"}
        </Button>
      )}
    </div>
  );
}

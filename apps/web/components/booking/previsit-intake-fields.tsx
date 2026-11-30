"use client";

import React, { useId, type Dispatch, type SetStateAction } from "react";
import {
  PREVISIT_INTAKE_FIELD_DEFINITIONS,
  PREVISIT_INTAKE_FIELD_MAX_LENGTH,
  type PrevisitIntake,
  type PrevisitIntakeFieldKey,
} from "@/lib/booking/previsit-intake";
import { cn } from "@/lib/utils";
import { useOptionalLocale } from "@/lib/i18n";

const FIELD_COPY_AR: Record<
  PrevisitIntakeFieldKey,
  { label: string; placeholder: string }
> = {
  serviceAddress: {
    label: "عنوان الخدمة أو المزرعة",
    placeholder: "العنوان، اسم المزرعة، البوابة، الوحدة أو إرشادات الوصول",
  },
  symptoms: {
    label: "الأعراض أو العلامات الحالية",
    placeholder: "ما الذي تلاحظه الآن؟",
  },
  concernOnset: {
    label: "متى بدأت أو تغيّرت",
    placeholder: "اذكر التوقيت وهل الحالة تتحسن أم تسوء",
  },
  currentMedications: {
    label: "الأدوية أو المكملات الحالية",
    placeholder: "الأسماء والجرعات والمواعيد إن كانت معروفة",
  },
  allergies: {
    label: "الحساسية المعروفة أو التفاعلات السابقة",
    placeholder: "تشمل الأدوية أو اللقاحات أو الأطعمة أو أي تفاعلات أخرى",
  },
  medicalHistory: {
    label: "التاريخ الطبي ذو الصلة",
    placeholder: "تشخيصات أو إجراءات سابقة أو نوبات مشابهة",
  },
  diet: {
    label: "النظام الغذائي",
    placeholder: "الطعام أو الرعي أو أي تغييرات حديثة أو تعرّض محتمل",
  },
  handlingNotes: {
    label: "ملاحظات التعامل أو الوصول",
    placeholder: "الطباع، الحاجة إلى التقييد، إرشادات البوابة أو ملاحظات الوصول",
  },
};

export interface PrevisitIntakeFieldsProps {
  enabledFieldKeys: readonly PrevisitIntakeFieldKey[];
  value: PrevisitIntake;
  onChange: Dispatch<SetStateAction<PrevisitIntake>>;
  disabled?: boolean;
  className?: string;
}

/** Controlled, client-facing pre-visit context fields. */
export function PrevisitIntakeFields({
  enabledFieldKeys,
  value,
  onChange,
  disabled = false,
  className,
}: PrevisitIntakeFieldsProps) {
  const idPrefix = useId();
  const isAr = useOptionalLocale() === "ar";
  const enabledFields = new Set(enabledFieldKeys);
  const fields = PREVISIT_INTAKE_FIELD_DEFINITIONS.filter(({ key }) =>
    enabledFields.has(key),
  );

  if (fields.length === 0) return null;

  const descriptionId = `${idPrefix}-description`;

  return (
    <details
      className={cn(
        "rounded-xl border border-border bg-surface p-4",
        className,
      )}
    >
      <summary className="cursor-pointer text-sm font-semibold text-foreground">
        {isAr ? "موقع الزيارة والتفاصيل الصحية" : "Visit location and health details"}
        <span className="ms-1 font-normal text-muted-foreground">
          {isAr ? "(اختياري)" : "(optional)"}
        </span>
      </summary>
      <p id={descriptionId} className="mt-2 text-xs leading-5 text-muted-foreground">
        {isAr
          ? "شارك مكان الزيارة وأي معلومات تساعد العيادة على الاستعداد. هذه بيانات يقدّمها المالك وتبقى غير مؤكدة حتى يراجعها الفريق الطبي ويؤكدها."
          : "Share where the visit should happen and anything that would help the clinic prepare. These are owner-reported details and remain unverified until the care team reviews and confirms them."}
      </p>
      <div className="mt-4 space-y-4">
        {fields.map((field) => {
          const fieldId = `${idPrefix}-intake-${field.key}`;

          return (
            <div key={field.key}>
              <label
                htmlFor={fieldId}
                className="mb-1.5 block text-sm font-medium text-foreground"
              >
                {isAr ? FIELD_COPY_AR[field.key].label : field.label}
              </label>
              <textarea
                id={fieldId}
                aria-describedby={descriptionId}
                value={value[field.key] ?? ""}
                onChange={(event) => {
                  const nextValue = event.currentTarget.value;
                  onChange((current) => ({
                    ...current,
                    [field.key]: nextValue || undefined,
                  }));
                }}
                disabled={disabled}
                rows={2}
                maxLength={PREVISIT_INTAKE_FIELD_MAX_LENGTH}
                placeholder={
                  isAr ? FIELD_COPY_AR[field.key].placeholder : field.placeholder
                }
                className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>
          );
        })}
      </div>
    </details>
  );
}

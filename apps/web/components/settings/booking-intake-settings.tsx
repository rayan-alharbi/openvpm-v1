"use client";

import {
  PREVISIT_INTAKE_FIELD_DEFINITIONS,
  type PrevisitIntakeFieldKey,
} from "@/lib/booking/previsit-intake";
import { useTranslation } from "@/lib/i18n";

/** Arabic copy for the shared intake catalog (the catalog itself is English-only). */
const FIELD_COPY_AR: Record<
  PrevisitIntakeFieldKey,
  { label: string; placeholder: string }
> = {
  serviceAddress: {
    label: "عنوان الزيارة أو المزرعة",
    placeholder: "العنوان، اسم المزرعة، البوابة، أو وصف طريق الوصول",
  },
  symptoms: {
    label: "الأعراض أو العلامات الحالية",
    placeholder: "ما الذي تلاحظه على الحيوان حالياً؟",
  },
  concernOnset: {
    label: "متى بدأت المشكلة أو تغيّرت",
    placeholder: "اذكر التوقيت وهل الحالة تتحسن أم تسوء",
  },
  currentMedications: {
    label: "الأدوية أو المكملات الحالية",
    placeholder: "الأسماء والجرعات والمواعيد إن كانت معروفة",
  },
  allergies: {
    label: "الحساسية المعروفة أو التفاعلات السابقة",
    placeholder: "تشمل الأدوية أو اللقاحات أو الأطعمة أو غيرها",
  },
  medicalHistory: {
    label: "التاريخ الطبي ذو الصلة",
    placeholder: "تشخيصات أو إجراءات سابقة أو حالات مشابهة",
  },
  diet: {
    label: "التغذية",
    placeholder: "نوع الأكل، الرعي، أي تغييرات حديثة أو تعرّض محتمل",
  },
  handlingNotes: {
    label: "ملاحظات التعامل أو الوصول",
    placeholder: "طباع الحيوان، احتياجات التثبيت، اتجاهات البوابة أو ملاحظات الوصول",
  },
};

export type BookingIntakeSettingsProps = {
  selectedFieldKeys: readonly PrevisitIntakeFieldKey[];
  onChange: (selectedFieldKeys: PrevisitIntakeFieldKey[]) => void;
  disabled?: boolean;
};

/** Controlled field picker for the clinic's public appointment request. */
export function BookingIntakeSettings({
  selectedFieldKeys,
  onChange,
  disabled = false,
}: BookingIntakeSettingsProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const selectedFieldKeySet = new Set(selectedFieldKeys);

  function updateField(fieldKey: PrevisitIntakeFieldKey, checked: boolean) {
    if (selectedFieldKeySet.has(fieldKey) === checked) return;

    const nextFieldKeys = PREVISIT_INTAKE_FIELD_DEFINITIONS.flatMap(
      ({ key }) =>
        (key === fieldKey ? checked : selectedFieldKeySet.has(key))
          ? [key]
          : [],
    );
    onChange(nextFieldKeys);
  }

  return (
    <section
      className="space-y-4 rounded-xl border border-gray-200 p-4"
      aria-labelledby="booking-intake-settings-heading"
    >
      <div>
        <h3
          id="booking-intake-settings-heading"
          className="text-sm font-semibold text-gray-900"
        >
          {isAr ? "حقول الاستبيان قبل الزيارة" : "Pre-visit intake fields"}
        </h3>
        <p className="mt-1 text-sm text-gray-500">
          {isAr
            ? "تظهر الحقول المختارة في نموذج طلب الموعد العام. تبقى الإجابات كما أدخلها المالك ولا تستبدل بيانات العميل أو الحيوان المحفوظة."
            : "Selected fields appear on the public appointment request. Responses remain owner-reported and do not overwrite saved client or patient information."}
        </p>
      </div>

      <fieldset className="space-y-3" disabled={disabled}>
        <legend className="sr-only">
          {isAr ? "حقول طلب الموعد العام" : "Public appointment request fields"}
        </legend>
        {PREVISIT_INTAKE_FIELD_DEFINITIONS.map((field) => {
          const inputId = `booking-intake-${field.key}`;
          const copy = isAr ? FIELD_COPY_AR[field.key] : field;

          return (
            <div key={field.key} className="flex items-start gap-3">
              <input
                id={inputId}
                type="checkbox"
                checked={selectedFieldKeySet.has(field.key)}
                disabled={disabled}
                onChange={(event) =>
                  updateField(field.key, event.currentTarget.checked)
                }
                className="mt-1 h-4 w-4 rounded border-gray-300 accent-teal-600"
              />
              <label htmlFor={inputId} className="min-w-0 text-sm">
                <span className="block font-medium text-gray-800">
                  {copy.label}
                </span>
                <span className="block text-gray-500">{copy.placeholder}</span>
              </label>
            </div>
          );
        })}
      </fieldset>

      <p className="text-sm text-gray-500">
        {isAr
          ? "جميع الحقول اختيارية. اترك كل الحقول بدون تحديد لإخفاء هذا القسم من نموذج الطلب العام."
          : "All fields are optional. Leave every field unchecked to hide this section from the public request form."}
      </p>
    </section>
  );
}

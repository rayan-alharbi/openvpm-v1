import {
  FieldVisitBillingStatus,
  FieldVisitClinicalStatus,
  FieldVisitItemStatus,
  FieldVisitItemType,
  FieldVisitStageStatus,
} from "./types";
import { intlLocale } from "@/lib/i18n/format";

/**
 * Field-visit formatting helpers. Plain "ar-SA" renders the Hijri calendar
 * and Arabic-Indic digits, which disagrees with invoices and the rest of the
 * app, so every helper goes through `intlLocale` (Gregorian, Latin digits).
 * `locale` defaults to Arabic, the field-visit module's primary language.
 */
type UiLocale = string | undefined;

function en(locale: UiLocale): boolean {
  return locale === "en";
}

export function formatSAR(cents: number, locale: UiLocale = "ar"): string {
  const amount = (cents / 100).toLocaleString(intlLocale(locale), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return en(locale) ? `SAR ${amount}` : `${amount} ر.س`;
}

export function formatRiyadhDateTime(
  dateStr?: string | Date | null,
  locale: UiLocale = "ar"
): string {
  if (!dateStr) return "—";
  try {
    const date = typeof dateStr === "string" ? new Date(dateStr) : dateStr;
    if (isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat(intlLocale(locale), {
      timeZone: "Asia/Riyadh",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return String(dateStr);
  }
}

export function formatRiyadhDate(
  dateStr?: string | Date | null,
  locale: UiLocale = "ar"
): string {
  if (!dateStr) return "—";
  try {
    const date = typeof dateStr === "string" ? new Date(dateStr) : dateStr;
    if (isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat(intlLocale(locale), {
      timeZone: "Asia/Riyadh",
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(date);
  } catch {
    return String(dateStr);
  }
}

export function formatRiyadhTime(
  dateStr?: string | Date | null,
  locale: UiLocale = "ar"
): string {
  if (!dateStr) return "—";
  try {
    const date = typeof dateStr === "string" ? new Date(dateStr) : dateStr;
    if (isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat(intlLocale(locale), {
      timeZone: "Asia/Riyadh",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return String(dateStr);
  }
}

export function formatHeadCount(
  count: number | null | undefined,
  locale: UiLocale = "ar"
): string {
  if (count === null || count === undefined) {
    return en(locale) ? "Not counted yet" : "غير محدد (لم يُعد بعد)";
  }
  if (count === 0) {
    return en(locale) ? "0 head (verified)" : "0 رأس (تم التحقق)";
  }
  const formatted = count.toLocaleString(intlLocale(locale));
  return en(locale) ? `${formatted} head` : `${formatted} رأس`;
}

export function getStageStatusBadge(
  status: FieldVisitStageStatus,
  locale: UiLocale = "ar"
): {
  label: string;
  variant: "default" | "secondary" | "success" | "warning" | "destructive" | "info" | "outline";
} {
  const e = en(locale);
  switch (status) {
    case "scheduled":
      return { label: e ? "Scheduled" : "مجدولة", variant: "warning" };
    case "in_progress":
      return { label: e ? "In progress" : "قيد التنفيذ", variant: "info" };
    case "completed":
      return { label: e ? "Completed" : "مكتملة", variant: "success" };
    case "cancelled":
      return { label: e ? "Cancelled" : "ملغاة", variant: "destructive" };
    default:
      return { label: status, variant: "outline" };
  }
}

export function getClinicalStatusBadge(
  status: FieldVisitClinicalStatus,
  locale: UiLocale = "ar"
): {
  label: string;
  variant: "default" | "secondary" | "success" | "warning" | "destructive" | "info" | "outline";
} {
  const e = en(locale);
  switch (status) {
    case "draft":
      return { label: e ? "Clinical draft" : "مسودة سريرية", variant: "secondary" };
    case "finalized":
      return { label: e ? "Clinically finalized" : "سريري معتمد", variant: "success" };
    case "amended":
      return { label: e ? "Amended after sign-off" : "معدل بعد الاعتماد", variant: "info" };
    default:
      return { label: status, variant: "outline" };
  }
}

export function getBillingStatusBadge(
  status: FieldVisitBillingStatus,
  locale: UiLocale = "ar"
): {
  label: string;
  variant: "default" | "secondary" | "success" | "warning" | "destructive" | "info" | "outline";
} {
  const e = en(locale);
  switch (status) {
    case "pending":
      return { label: e ? "Awaiting billing" : "بانتظار الفوترة", variant: "warning" };
    case "invoiced":
      return { label: e ? "Invoiced" : "تم إصدار الفاتورة", variant: "success" };
    case "paid":
      return { label: e ? "Paid" : "مدفوعة", variant: "success" };
    case "exempt":
      return { label: e ? "Fee exempt" : "معفى من الرسوم", variant: "secondary" };
    default:
      return { label: status, variant: "outline" };
  }
}

export function getItemTypeLabel(
  type: FieldVisitItemType,
  locale: UiLocale = "ar"
): string {
  const e = en(locale);
  switch (type) {
    case "service":
      return e ? "Veterinary service" : "خدمة بيطرية";
    case "examination":
      return e ? "Clinical exam" : "فحص سريري";
    case "test":
      return e ? "Lab test / sample" : "فحص مخبري / عينة";
    case "consumable":
      return e ? "Consumables & supplies" : "مستهلكات ومستلزمات";
    default:
      return type;
  }
}

export function getItemStatusBadge(
  status: FieldVisitItemStatus,
  locale: UiLocale = "ar"
): {
  label: string;
  variant: "default" | "secondary" | "success" | "warning" | "destructive" | "info" | "outline";
} {
  const e = en(locale);
  switch (status) {
    case "planned":
      return { label: e ? "Planned" : "مخطط", variant: "secondary" };
    case "executed":
      return { label: e ? "Done" : "تم التنفيذ", variant: "success" };
    case "cancelled":
      return { label: e ? "Cancelled" : "ملغي", variant: "destructive" };
    default:
      return { label: status, variant: "outline" };
  }
}

import {
  FieldVisitBillingStatus,
  FieldVisitClinicalStatus,
  FieldVisitItemStatus,
  FieldVisitItemType,
  FieldVisitStageStatus,
} from "./types";

export function formatSAR(cents: number): string {
  const amount = (cents / 100).toLocaleString("ar-SA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${amount} ر.س`;
}

export function formatRiyadhDateTime(
  dateStr?: string | Date | null
): string {
  if (!dateStr) return "—";
  try {
    const date = typeof dateStr === "string" ? new Date(dateStr) : dateStr;
    if (isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("ar-SA", {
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

export function formatRiyadhDate(dateStr?: string | Date | null): string {
  if (!dateStr) return "—";
  try {
    const date = typeof dateStr === "string" ? new Date(dateStr) : dateStr;
    if (isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("ar-SA", {
      timeZone: "Asia/Riyadh",
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(date);
  } catch {
    return String(dateStr);
  }
}

export function formatRiyadhTime(dateStr?: string | Date | null): string {
  if (!dateStr) return "—";
  try {
    const date = typeof dateStr === "string" ? new Date(dateStr) : dateStr;
    if (isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("ar-SA", {
      timeZone: "Asia/Riyadh",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return String(dateStr);
  }
}

export function formatHeadCount(count: number | null | undefined): string {
  if (count === null || count === undefined) {
    return "غير محدد (لم يُعد بعد)";
  }
  if (count === 0) {
    return "0 رأس (تم التحقق)";
  }
  return `${count.toLocaleString("ar-SA")} رأس`;
}

export function getStageStatusBadge(status: FieldVisitStageStatus): {
  label: string;
  variant: "default" | "secondary" | "success" | "warning" | "destructive" | "info" | "outline";
} {
  switch (status) {
    case "scheduled":
      return { label: "مجدولة", variant: "warning" };
    case "in_progress":
      return { label: "قيد التنفيذ", variant: "info" };
    case "completed":
      return { label: "مكتملة", variant: "success" };
    case "cancelled":
      return { label: "ملغاة", variant: "destructive" };
    default:
      return { label: status, variant: "outline" };
  }
}

export function getClinicalStatusBadge(status: FieldVisitClinicalStatus): {
  label: string;
  variant: "default" | "secondary" | "success" | "warning" | "destructive" | "info" | "outline";
} {
  switch (status) {
    case "draft":
      return { label: "مسودة سريرية", variant: "secondary" };
    case "finalized":
      return { label: "سريري معتمد", variant: "success" };
    case "amended":
      return { label: "معدل بعد الاعتماد", variant: "info" };
    default:
      return { label: status, variant: "outline" };
  }
}

export function getBillingStatusBadge(status: FieldVisitBillingStatus): {
  label: string;
  variant: "default" | "secondary" | "success" | "warning" | "destructive" | "info" | "outline";
} {
  switch (status) {
    case "pending":
      return { label: "بانتظار الفوترة", variant: "warning" };
    case "invoiced":
      return { label: "تم إصدار الفاتورة", variant: "success" };
    case "paid":
      return { label: "مدفوعة", variant: "success" };
    case "exempt":
      return { label: "معفى من الرسوم", variant: "secondary" };
    default:
      return { label: status, variant: "outline" };
  }
}

export function getItemTypeLabel(type: FieldVisitItemType): string {
  switch (type) {
    case "service":
      return "خدمة بيطرية";
    case "examination":
      return "فحص سريري";
    case "test":
      return "فحص مخبري / عينة";
    case "consumable":
      return "مستهلكات ومستلزمات";
    default:
      return type;
  }
}

export function getItemStatusBadge(status: FieldVisitItemStatus): {
  label: string;
  variant: "default" | "secondary" | "success" | "warning" | "destructive" | "info" | "outline";
} {
  switch (status) {
    case "planned":
      return { label: "مخطط", variant: "secondary" };
    case "executed":
      return { label: "تم التنفيذ", variant: "success" };
    case "cancelled":
      return { label: "ملغي", variant: "destructive" };
    default:
      return { label: status, variant: "outline" };
  }
}

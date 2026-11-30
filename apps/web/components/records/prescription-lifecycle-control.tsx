"use client";

import { useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  PRESCRIPTION_LIFECYCLE_REASON_MAX_LENGTH,
  isPrescriptionLifecycleReasonValid,
  prescriptionLifecycleHistoryLabel,
  type PrescriptionStatus,
} from "@/lib/records/prescription-lifecycle";
import { intlLocale, useTranslation } from "@/lib/i18n";

type ActionMode = "refill" | "complete" | "cancel";

export interface PrescriptionLifecycleControlProps {
  prescription: {
    id: string;
    effectiveStatus: PrescriptionStatus;
    productId: string | null;
    quantity: number | null;
    refillsRemaining: number;
  };
  canManage: boolean;
  timeZone?: string | null;
  onChanged: () => void | Promise<void>;
}

const DISPENSE_CHARGE_STATUS_AR: Record<string, string> = {
  pending: "بانتظار الفوترة",
  invoiced: "مُفوترة",
  waived: "معفاة من الرسوم",
};

function formatEventTime(
  value: Date | string,
  timeZone?: string | null,
  locale?: string,
) {
  const date = value instanceof Date ? value : new Date(value);
  try {
    return date.toLocaleString(intlLocale(locale), {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: timeZone ?? undefined,
    });
  } catch {
    return date.toLocaleString(intlLocale(locale), {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }
}

export function PrescriptionLifecycleControl({
  prescription,
  canManage,
  timeZone,
  onChanged,
}: PrescriptionLifecycleControlProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [historyOpen, setHistoryOpen] = useState(false);
  const [mode, setMode] = useState<ActionMode | null>(null);
  const [reason, setReason] = useState("");
  const operationId = useRef<string | null>(null);
  const history = trpc.records.listPrescriptionEvents.useQuery(
    { prescriptionId: prescription.id },
    { enabled: historyOpen },
  );

  const resetAction = () => {
    setMode(null);
    setReason("");
    operationId.current = null;
  };
  const finishAction = async (message: string) => {
    toast.success(message);
    await Promise.all([Promise.resolve(onChanged()), history.refetch()]);
    resetAction();
  };
  const refill = trpc.records.recordPrescriptionRefill.useMutation({
    onSuccess: (result) =>
      finishAction(
        result.event.eventType === "refill_dispensed"
          ? isAr
            ? "صُرفت إعادة التعبئة من مخزون العيادة؛ وأُنشئ بند فوترة"
            : "Clinic-stock refill dispensed; billing work created"
          : isAr
            ? "تم اعتماد إعادة التعبئة من صيدلية خارجية"
            : "External refill authorized",
      ),
    onError: (error) => toast.error(error.message),
  });
  const complete = trpc.records.completePrescription.useMutation({
    onSuccess: () =>
      finishAction(isAr ? "اكتملت الوصفة" : "Prescription completed"),
    onError: (error) => toast.error(error.message),
  });
  const cancel = trpc.records.cancelPrescription.useMutation({
    onSuccess: () =>
      finishAction(isAr ? "أُلغيت الوصفة" : "Prescription cancelled"),
    onError: (error) => toast.error(error.message),
  });
  const isPending = refill.isPending || complete.isPending || cancel.isPending;
  const isActive = prescription.effectiveStatus === "active";
  const isExternalPrescription = !prescription.productId;
  const hasInvalidInventoryLink = Boolean(
    prescription.productId &&
    (!prescription.quantity || prescription.quantity <= 0),
  );
  const canRefill =
    isActive && prescription.refillsRemaining > 0 && !hasInvalidInventoryLink;

  const openAction = (nextMode: ActionMode) => {
    setMode(nextMode);
    setReason("");
    operationId.current = null;
  };

  const submitAction = () => {
    operationId.current ??= crypto.randomUUID();
    if (mode === "refill") {
      refill.mutate({
        id: prescription.id,
        operationId: operationId.current,
        note: reason.trim() || undefined,
      });
      return;
    }
    if (!mode || !isPrescriptionLifecycleReasonValid(reason)) return;
    const input = {
      id: prescription.id,
      operationId: operationId.current,
      reason: reason.trim(),
    };
    if (mode === "complete") complete.mutate(input);
    if (mode === "cancel") cancel.mutate(input);
  };

  return (
    <div className="min-w-[18rem] space-y-2 text-start">
      <div className="flex flex-wrap justify-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((open) => !open)}
        >
          {historyOpen ? (
            <ChevronUp className="me-1 h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="me-1 h-3.5 w-3.5" />
          )}
          {isAr ? "السجل" : "History"}
        </Button>
        {canManage && isActive ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canRefill || isPending}
              title={
                canRefill
                  ? isExternalPrescription
                    ? isAr
                      ? "اعتماد إعادة تعبئة واحدة من صيدلية خارجية"
                      : "Authorize one external-pharmacy refill"
                    : isAr
                      ? "صرف إعادة تعبئة واحدة من مخزون العيادة"
                      : "Dispense one clinic-stock refill"
                  : hasInvalidInventoryLink
                    ? isAr
                      ? "الوصفة المرتبطة بالمخزون لا تحتوي على كمية صرف موجبة"
                      : "The linked inventory prescription is missing a positive dispensing quantity"
                    : isAr
                      ? "لا توجد إعادات تعبئة متبقية لهذه الوصفة"
                      : "This prescription has no remaining refills"
              }
              onClick={() => openAction("refill")}
            >
              <RotateCcw className="me-1 h-3.5 w-3.5" />
              {isExternalPrescription
                ? isAr ? "اعتماد إعادة التعبئة" : "Authorize refill"
                : isAr ? "إعادة تعبئة" : "Refill"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isPending}
              onClick={() => openAction("complete")}
            >
              <Check className="me-1 h-3.5 w-3.5" />
              {isAr ? "إكمال" : "Complete"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isPending}
              onClick={() => openAction("cancel")}
            >
              <X className="me-1 h-3.5 w-3.5" />
              {isAr ? "إلغاء الوصفة" : "Cancel"}
            </Button>
          </>
        ) : null}
      </div>

      {mode ? (
        <div className="ms-auto max-w-sm rounded-md border border-border bg-background p-3">
          <p className="text-sm font-medium">
            {mode === "refill"
              ? isExternalPrescription
                ? isAr ? "اعتماد إعادة التعبئة من صيدلية خارجية" : "Authorize external-pharmacy refill"
                : isAr
                  ? `صرف ${prescription.quantity ?? "--"} من المخزون`
                  : `Dispense ${prescription.quantity ?? "--"} from inventory`
              : mode === "complete"
                ? isAr ? "إكمال الوصفة" : "Complete prescription"
                : isAr ? "إلغاء الوصفة" : "Cancel prescription"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {mode === "refill"
              ? isExternalPrescription
                ? isAr
                  ? "يسجّل هذا الاعتماد ويستهلك إعادة تعبئة واحدة، دون صرف من المخزون أو التواصل مع الصيدلية. تُحفظ الملاحظة الاختيارية في السجل."
                  : "This records authorization and uses one refill. It does not dispense stock or contact the pharmacy. An optional note is retained in history."
                : isAr
                  ? "يخصم هذا الكمية الأصلية من المخزون، ويسجّل إعادة التعبئة، ويستهلك إعادة تعبئة واحدة، وينشئ صرفًا غير مفوتر في الفوترة. يؤكد موظفو الفوترة مسودة الفاتورة أو يسجّل المسؤول سبب عدم الاحتساب."
                  : "This deducts the original quantity from stock, records the refill, uses one refill, and creates an unbilled dispense in Billing. Billing staff still confirm the draft invoice or an admin records a no-charge reason."
              : isAr
                ? "أدخل سببًا سريريًا (5 أحرف على الأقل). تغيير الحالة نهائي ومُدقَّق."
                : "Enter a clinical reason (at least 5 characters). The status change is permanent and audited."}
          </p>
          <Textarea
            className="mt-2 min-h-16"
            value={reason}
            maxLength={PRESCRIPTION_LIFECYCLE_REASON_MAX_LENGTH}
            aria-label={
              mode === "refill"
                ? isAr ? "ملاحظة إعادة التعبئة" : "Refill note"
                : isAr ? "السبب السريري" : "Clinical reason"
            }
            aria-invalid={
              mode !== "refill" &&
              reason.length > 0 &&
              !isPrescriptionLifecycleReasonValid(reason)
            }
            placeholder={
              mode === "refill"
                ? isAr ? "ملاحظة صرف اختيارية" : "Optional dispensing note"
                : isAr ? "سبب سريري مطلوب" : "Required clinical reason"
            }
            onChange={(event) => {
              setReason(event.target.value);
              operationId.current = null;
            }}
          />
          {mode === "refill" && !isExternalPrescription ? (
            <p className="mt-2 rounded bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
              {isAr
                ? "قيود سجل الأدوية المراقبة غير مؤتمتة. عند الحاجة، أكمل سجل الدواء المراقب المطلوب بشكل منفصل قبل الصرف."
                : "Controlled-substance log entries are not automated. If applicable, complete the required controlled drug record separately before dispensing."}
            </p>
          ) : null}
          <div className="mt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isPending}
              onClick={resetAction}
            >
              {isAr ? "رجوع" : "Back"}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                isPending ||
                (mode !== "refill" &&
                  !isPrescriptionLifecycleReasonValid(reason))
              }
              onClick={submitAction}
            >
              {isPending ? (
                <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />
              ) : null}
              {isAr ? "تأكيد" : "Confirm"}
            </Button>
          </div>
        </div>
      ) : null}

      {historyOpen ? (
        <div className="ms-auto max-w-sm rounded-md border border-border bg-muted/30 p-3">
          {history.isLoading ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />{" "}
              {isAr ? "جارٍ تحميل السجل…" : "Loading history…"}
            </p>
          ) : history.error || !history.data ? (
            <div className="space-y-2">
              <p className="text-xs text-destructive">
                {history.error?.message ??
                  (isAr
                    ? "تعذّر تحميل سجل الوصفة."
                    : "Unable to load prescription history.")}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={history.isFetching}
                onClick={() => history.refetch()}
              >
                {isAr ? "إعادة المحاولة" : "Retry"}
              </Button>
            </div>
          ) : history.data.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {isAr ? "لا يوجد سجل لدورة حياة الوصفة." : "No lifecycle history recorded."}
            </p>
          ) : (
            <ol className="space-y-3">
              {history.data.map((event) => (
                <li
                  key={event.id}
                  className="border-s-2 border-border ps-3 text-xs"
                >
                  <p className="font-medium">
                    {prescriptionLifecycleHistoryLabel({
                      eventType: event.eventType,
                      productId: event.productId,
                      quantity: event.quantity,
                    })}
                  </p>
                  <p className="text-muted-foreground">
                    {formatEventTime(event.createdAt, timeZone, locale)} ·{" "}
                    {event.actorName}
                  </p>
                  {event.eventType === "refill_dispensed" ? (
                    <p className="text-muted-foreground">
                      {isAr ? (
                        <>
                          صُرف {event.quantity}؛ المتبقي من إعادات الصرف:{" "}
                          {event.refillsAfter}
                        </>
                      ) : (
                        <>
                          Dispensed {event.quantity}; {event.refillsAfter} refill
                          {event.refillsAfter === 1 ? "" : "s"} remaining
                        </>
                      )}
                    </p>
                  ) : event.eventType === "refill_authorized" ? (
                    <p className="text-muted-foreground">
                      {isAr ? (
                        <>
                          اعتُمدت إعادة صرف خارجية؛ المتبقي من إعادات الصرف:{" "}
                          {event.refillsAfter}
                        </>
                      ) : (
                        <>
                          External refill authorized; {event.refillsAfter} refill
                          {event.refillsAfter === 1 ? "" : "s"} remaining
                        </>
                      )}
                    </p>
                  ) : null}
                  {event.dispenseChargeStatus ? (
                    <p className="mt-1 font-medium">
                      {isAr ? (
                        <>
                          الفوترة:{" "}
                          {DISPENSE_CHARGE_STATUS_AR[event.dispenseChargeStatus] ??
                            event.dispenseChargeStatus}
                          {event.dispenseChargeInvoiceId ? " على فاتورة" : ""}
                        </>
                      ) : (
                        <>
                          Billing: {event.dispenseChargeStatus}
                          {event.dispenseChargeInvoiceId ? " on invoice" : ""}
                        </>
                      )}
                    </p>
                  ) : null}
                  {event.reason ? <p className="mt-1">{event.reason}</p> : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : null}
    </div>
  );
}

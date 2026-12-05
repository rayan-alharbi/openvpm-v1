"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Loader2,
  RotateCcw,
  Percent,
  ListFilter,
  Info,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  halalasToSarString,
  moneyToHalalas,
  parseSarInputToHalalas,
} from "./billing-money";
import {
  creditAmountRequest,
  creditLinesRequest,
  creditRequestTotals,
  type CreditRequest,
  type FigureItem,
} from "./invoice-figures";
import {
  createPendingAttempts,
  InvoiceSubmitError,
  submitLegs,
  unknownOutcomeMessage,
} from "./billing-submit";
import {
  SUPERVISOR_APPROVAL_RATE_LIMITED,
  SUPERVISOR_APPROVAL_REJECTED,
  SUPERVISOR_APPROVAL_REQUIRED,
} from "@/lib/pos/supervisor-approval-errors";
import {
  SupervisorApprovalDialog,
  type SupervisorApprovalInput,
} from "./supervisor-approval-dialog";

export type CreditNoteReasonCode =
  | "return"
  | "discount"
  | "error_correction"
  | "cancellation";

export interface InvoiceLineItem extends FigureItem {
  description: string;
}

interface CreditAttempt {
  payload: {
    invoiceId: string;
    reasonCode: CreditNoteReasonCode;
    reasonText: string;
    idempotencyKey: string;
  } & CreditRequest;
  totalHalalas: number;
}

const pendingCredits = createPendingAttempts<CreditAttempt>();

export interface CreditNoteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: {
    id: string;
    invoiceNumber?: string | null;
    total: string | number | null;
    subtotal?: string | number | null;
    tax?: string | number | null;
    paidAmount?: string | number | null;
    balanceDue?: string | number | null;
    clientName?: string | null;
    isTaxInclusive?: boolean | null;
    taxCategory?: string | null;
    items?: InvoiceLineItem[];
  };
  onCreditNoteSuccess?: () => void;
}

const REASON_MIN_LENGTH = 5;
const REASON_MAX_LENGTH = 500;

const REASON_CODES: Array<{
  code: CreditNoteReasonCode;
  labelAr: string;
  labelEn: string;
  descriptionAr: string;
  descriptionEn: string;
}> = [
  {
    code: "return",
    labelAr: "إرجاع أصناف أو أدوية",
    labelEn: "Goods / Medication Return",
    descriptionAr: "إعادة الأدوية أو المستلزمات الطبية غير المستخدمة",
    descriptionEn: "Unused medication or supplies returned by the client",
  },
  {
    code: "discount",
    labelAr: "خصم بعد البيع / تسوية سعر",
    labelEn: "Post-Sale Discount / Allowance",
    descriptionAr: "منح خصم تجاري أو تعديل تسعير بعد إصدار الفاتورة",
    descriptionEn: "A discount or price adjustment granted after issuing",
  },
  {
    code: "error_correction",
    labelAr: "تصحيح خطأ بيانات أو تسعير بالفاتورة",
    labelEn: "Invoice Error Correction",
    descriptionAr: "تعديل كمية زائدة، بند مكرر، أو سعر مسجل بالخطأ",
    descriptionEn: "Over-charged quantity, duplicate line or wrong price",
  },
  {
    code: "cancellation",
    labelAr: "إلغاء المعاملة بالكامل",
    labelEn: "Full Transaction Cancellation",
    descriptionAr: "إلغاء الخدمة أو الزيارة البيطرية بالكامل",
    descriptionEn: "The service or visit is cancelled in full",
  },
];

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function CreditNoteDialog({
  open,
  onOpenChange,
  invoice,
  onCreditNoteSuccess,
}: CreditNoteDialogProps) {
  const { locale, t } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const formatHalalas = (halalas: number) =>
    `${halalasToSarString(halalas)} ${isAr ? "ر.س." : "SAR"}`;
  const formatMoney = (amount: number | string | null | undefined) =>
    formatHalalas(moneyToHalalas(amount));

  // Mode: "lines" (select specific lines & quantities) vs "amount" (custom partial credit amount)
  const [creditMode, setCreditMode] = useState<"lines" | "amount">("lines");
  const [reasonCode, setReasonCode] = useState<CreditNoteReasonCode>("return");
  const [reasonExplanation, setReasonExplanation] = useState<string>("");
  const [customAmount, setCustomAmount] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");

  // Line item selection state: { [itemId]: { selected: boolean, quantity: number } }
  const [selectedLines, setSelectedLines] = useState<
    Record<string, { selected: boolean; quantity: number }>
  >({});

  const invoiceItems = useMemo(() => invoice.items ?? [], [invoice.items]);
  const invoiceTotalHalalas = Math.max(0, moneyToHalalas(invoice.total));

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // An attempt with no known outcome: it can only be resent unchanged.
  const [pending, setPending] = useState<CreditAttempt | undefined>(undefined);
  const wasOpenRef = useRef(false);
  // An over-limit attempt waiting for a supervisor's PIN. The PIN itself is
  // never stored here or in `pendingCredits`; it is added only when sent.
  const [approvalAttempt, setApprovalAttempt] = useState<CreditAttempt | null>(null);

  // Initialize only on the closed -> open transition. The parent passes new
  // props on every render; re-running would mint a new key between retries.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const unresolved = pendingCredits.get(invoice.id);
      setPending(unresolved);
      setApprovalAttempt(null);
      setErrorMessage(unresolved ? unknownOutcomeMessage(isAr) : null);
      setIdempotencyKey(unresolved?.payload.idempotencyKey ?? generateUuid());
      setReasonCode("return");
      setReasonExplanation("");
      setCreditMode(invoiceItems.length > 0 ? "lines" : "amount");
      setCustomAmount("");

      const initialLines: Record<string, { selected: boolean; quantity: number }> = {};
      invoiceItems.forEach((item) => {
        initialLines[item.id] = {
          selected: false,
          quantity: Number(item.quantity) || 1,
        };
      });
      setSelectedLines(initialLines);
    }
    wasOpenRef.current = open;
  }, [open, invoiceItems, invoice.id, isAr]);

  // Handle line checkbox toggle
  const toggleLineSelect = (itemId: string) => {
    setSelectedLines((prev) => {
      const current = prev[itemId];
      if (!current) return prev;
      return {
        ...prev,
        [itemId]: {
          ...current,
          selected: !current.selected,
        },
      };
    });
  };

  // Handle line quantity change
  const updateLineQty = (itemId: string, maxQty: number, val: string) => {
    const parsed = parseFloat(val);
    const validQty = Math.max(0.001, Math.min(Number.isFinite(parsed) ? parsed : 0, maxQty));
    setSelectedLines((prev) => {
      const current = prev[itemId];
      if (!current) return prev;
      return {
        ...prev,
        [itemId]: {
          ...current,
          quantity: validQty,
        },
      };
    });
  };

  const customAmountHalalas = parseSarInputToHalalas(customAmount);

  // The preview runs the server's calculation on the request that will be sent.
  const creditRequest: CreditRequest =
    creditMode === "lines"
      ? creditLinesRequest(
          invoice,
          Object.entries(selectedLines)
            .filter(([, line]) => line.selected)
            .map(([lineId, line]) => ({ lineId, quantity: line.quantity }))
        )
      : creditAmountRequest(invoice, customAmountHalalas ?? 0);
  const previewTotals = creditRequestTotals(invoice, creditRequest);
  const lineCreditHalalas = (lineId: string, quantity: number) =>
    creditRequestTotals(invoice, creditLinesRequest(invoice, [{ lineId, quantity }])).totalHalalas;
  const creditSubtotalHalalas = previewTotals.netHalalas;
  const creditVatHalalas = previewTotals.vatHalalas;
  const creditTotalHalalas = previewTotals.totalHalalas;

  // Validation
  const trimmedReasonLength = reasonExplanation.trim().length;
  const isReasonValid = trimmedReasonLength >= REASON_MIN_LENGTH;
  const isAmountValid =
    creditTotalHalalas > 0 &&
    creditTotalHalalas <= invoiceTotalHalalas &&
    (creditMode === "lines" || customAmountHalalas !== null);
  const isOverInvoiceTotal = creditTotalHalalas > invoiceTotalHalalas;
  const canSubmit = !isSubmitting && (pending !== undefined || (isReasonValid && isAmountValid));

  const createSaudiCreditNote = trpc.saudiBilling.createCreditNote.useMutation();

  const handleOpenChange = (next: boolean) => {
    // Keep the dialog up until the server answers, so the outcome is visible.
    if (!next && isSubmitting) return;
    onOpenChange(next);
  };

  /** Sends an attempt, with a supervisor's approval when one was given. */
  const sendAttempt = async (attempt: CreditAttempt, approval?: SupervisorApprovalInput) => {
    pendingCredits.set(invoice.id, attempt);
    await submitLegs({
      legs: [{ id: attempt.payload.idempotencyKey, payload: attempt.payload }],
      recordedIds: [],
      priorUnknown: pending !== undefined,
      send: (payload) =>
        createSaudiCreditNote.mutateAsync(
          approval ? { ...payload, supervisorOverride: approval } : payload
        ),
    });
    pendingCredits.clear(invoice.id);
    setPending(undefined);
  };

  const handleIssueCreditNote = async () => {
    if (!canSubmit) return;

    setIsSubmitting(true);
    setErrorMessage(null);
    // A retry resends the stored attempt: same key, same content.
    const attempt: CreditAttempt = pending ?? {
      payload: {
        invoiceId: invoice.id,
        reasonCode,
        reasonText: reasonExplanation.trim(),
        idempotencyKey,
        ...creditRequest,
      },
      totalHalalas: creditTotalHalalas,
    };
    try {
      await sendAttempt(attempt);
      onIssued(attempt);
    } catch (err: any) {
      handleFailure(err, attempt);
    } finally {
      setIsSubmitting(false);
    }
  };

  /** The supervisor approved in the PIN prompt: resend with their PIN. */
  const handleApprove = async (approval: SupervisorApprovalInput) => {
    const attempt = approvalAttempt;
    if (!attempt) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      await sendAttempt(attempt, approval);
      setApprovalAttempt(null);
      onIssued(attempt);
    } catch (err: any) {
      const reason = err instanceof InvoiceSubmitError ? err.approvalReason : null;
      if (
        reason === SUPERVISOR_APPROVAL_REJECTED ||
        reason === SUPERVISOR_APPROVAL_RATE_LIMITED ||
        (err instanceof InvoiceSubmitError && err.code === "TOO_MANY_REQUESTS")
      ) {
        // Nothing was recorded: keep the prompt open so the PIN can be re-entered.
        pendingCredits.clear(invoice.id);
        throw err;
      }
      setApprovalAttempt(null);
      handleFailure(err, attempt);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleApprovalOpenChange = (next: boolean) => {
    if (next || isSubmitting) return;
    setApprovalAttempt(null);
    setErrorMessage(t("billing.supervisorApproval.creditNoteOverLimit"));
  };

  const onIssued = (attempt: CreditAttempt) => {
    toast.success(
      isAr
        ? `تم إصدار الإشعار الدائن بنجاح بمبلغ ${formatHalalas(attempt.totalHalalas)}`
        : `Credit note issued for ${formatHalalas(attempt.totalHalalas)}`
    );

    utils.billing.listInvoices.invalidate();
    utils.billing.getInvoice.invalidate({ id: invoice.id });
    utils.billing.arSummary.invalidate();
    utils.billing.listAdjustments.invalidate({ invoiceId: invoice.id });
    utils.saudiBilling.listCreditNotes.invalidate({ invoiceId: invoice.id });
    utils.saudiBilling.listInvoices.invalidate();
    utils.saudiBilling.getInvoice.invalidate({ id: invoice.id });

    onCreditNoteSuccess?.();
    onOpenChange(false);
  };

  const handleFailure = (err: any, attempt: CreditAttempt) => {
    if (err instanceof InvoiceSubmitError && err.approvalReason === SUPERVISOR_APPROVAL_REQUIRED) {
      // Over the limit for this role: ask a supervisor, then resend as is.
      pendingCredits.clear(invoice.id);
      setPending(undefined);
      setApprovalAttempt(attempt);
      return;
    }
    console.error("Failed to issue credit note:", err);
    const kind = err instanceof InvoiceSubmitError ? err.kind : "unknown";
    let message: string;
    if (kind === "unknown") {
      setPending(attempt);
      message = unknownOutcomeMessage(isAr);
    } else {
      pendingCredits.clear(invoice.id);
      setPending(undefined);
      message =
        err.message ||
        (isAr
          ? "فشل إصدار الإشعار الدائن. يرجى مراجعة المدخلات."
          : "Couldn't issue the credit note. Please check the details.");
    }
    utils.billing.getInvoice.invalidate({ id: invoice.id });
    utils.saudiBilling.listCreditNotes.invalidate({ invoiceId: invoice.id });
    setErrorMessage(message);
    toast.error(message);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-3xl border-border bg-card p-6 shadow-2xl text-start">
        <DialogHeader className="border-b border-border pb-4 space-y-1">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600">
                <RotateCcw className="h-5 w-5" />
              </div>
              <div>
                <DialogTitle className="text-xl font-bold font-heading">
                  {isAr ? "إصدار إشعار دائن ضريبي" : "Issue credit note"}
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground">
                  {isAr
                    ? "إنشاء إشعار دائن مرتبط بالفاتورة الضريبية وفقاً لمتطلبات هيئة الزكاة والضريبة والجمارك (ZATCA)"
                    : "Create a credit note linked to the tax invoice, as ZATCA requires"}
                </DialogDescription>
              </div>
            </div>
            <Badge variant="outline" className="font-mono text-xs">
              {invoice.invoiceNumber || (isAr ? "فاتورة" : "Invoice")}
            </Badge>
          </div>

          {/* Reference Info Banner */}
          <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-3 text-start">
            <div className="border-e border-border/60 pe-2">
              <span className="text-[11px] text-muted-foreground block">
                {isAr ? "الفاتورة الأصلية" : "Original invoice"}
              </span>
              <span className="font-mono text-xs font-semibold">
                {invoice.invoiceNumber || invoice.id.slice(0, 8)}
              </span>
            </div>
            <div className="border-e border-border/60 pe-2">
              <span className="text-[11px] text-muted-foreground block">
                {isAr ? "إجمالي الفاتورة" : "Invoice total"}
              </span>
              <span className="font-mono text-xs font-semibold tabular-nums">
                {formatMoney(invoice.total)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-muted-foreground block">
                {isAr ? "العميل" : "Client"}
              </span>
              <span className="text-xs font-medium truncate block">
                {invoice.clientName || "—"}
              </span>
            </div>
          </div>
        </DialogHeader>

        {errorMessage && (
          <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/10 p-3 text-xs text-destructive">
            {errorMessage}
            {pending && ` (${formatHalalas(pending.totalHalalas)})`}
          </p>
        )}

        <fieldset disabled={pending !== undefined || isSubmitting} className="min-w-0 space-y-4 py-2">
          {/* Legal Notice Alert */}
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-300">
            <Info className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              {isAr ? (
                <>
                  <strong>تنبيه نظامي:</strong> لا يجوز تعديل أو حذف بنود الفاتورة الضريبية بعد إصدارها. إصدار الإشعار الدائن ينشئ وثيقة ضريبية جديدة ومستقلة تعكس استرداد أو تعديل الضريبة (15% VAT).
                </>
              ) : (
                <>
                  <strong>Compliance notice:</strong> lines on an issued tax invoice cannot be edited or deleted. A credit note is a separate tax document that reverses the amount and its 15% VAT.
                </>
              )}
            </div>
          </div>

          {/* Mode Switch: Line items vs Amount */}
          {invoiceItems.length > 0 && (
            <div className="flex items-center justify-between rounded-lg border border-border bg-background p-2">
              <span className="text-xs font-medium">
                {isAr ? "طريقة تحديد المرتجع / الخصم:" : "Credit by:"}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant={creditMode === "lines" ? "default" : "outline"}
                  aria-pressed={creditMode === "lines"}
                  size="sm"
                  className="h-7 text-xs gap-1"
                  onClick={() => setCreditMode("lines")}
                >
                  <ListFilter className="h-3 w-3" />
                  {isAr ? "تحديد بنود الفاتورة" : "Invoice lines"}
                </Button>
                <Button
                  type="button"
                  variant={creditMode === "amount" ? "default" : "outline"}
                  aria-pressed={creditMode === "amount"}
                  size="sm"
                  className="h-7 text-xs gap-1"
                  onClick={() => setCreditMode("amount")}
                >
                  <Percent className="h-3 w-3" />
                  {isAr ? "مبلغ مالي جزئي" : "Partial amount"}
                </Button>
              </div>
            </div>
          )}

          {/* Mode 1: Line Items Selection */}
          {creditMode === "lines" && invoiceItems.length > 0 && (
            <div className="rounded-lg border border-border overflow-hidden bg-background">
              <div className="bg-muted/40 px-3 py-2 text-xs font-semibold border-b border-border">
                {isAr ? "اختر البنود والكميات المراد عكسها" : "Choose the lines and quantities to credit"}
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-border">
                {invoiceItems.map((item) => {
                  const sel = selectedLines[item.id] || { selected: false, quantity: 1 };
                  const line = sel.selected ? lineCreditHalalas(item.id, sel.quantity) : null;
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center justify-between p-3 text-xs transition-colors ${
                        sel.selected ? "bg-primary/5" : "hover:bg-muted/20"
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={sel.selected}
                          onChange={() => toggleLineSelect(item.id)}
                          aria-label={isAr ? `اختيار البند: ${item.description}` : `Select line: ${item.description}`}
                          className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                        />
                        <div>
                          <p className="font-semibold text-foreground">
                            {item.description}
                          </p>
                          <p className="text-[11px] text-muted-foreground font-mono">
                            {isAr ? "سعر الوحدة:" : "Unit price:"} {formatMoney(item.unitPrice)} · {isAr ? "الكمية الأصلية:" : "Original qty:"} {item.quantity}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        {sel.selected && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-muted-foreground">{isAr ? "الكمية:" : "Qty:"}</span>
                            <Input
                              type="number"
                              min="0.001"
                              step="any"
                              max={item.quantity}
                              value={sel.quantity}
                              onChange={(e) =>
                                updateLineQty(item.id, Number(item.quantity), e.target.value)
                              }
                              aria-label={isAr ? `الكمية المعكوسة: ${item.description}` : `Quantity to credit: ${item.description}`}
                              className="h-7 w-20 font-mono text-xs tabular-nums text-center"
                            />
                          </div>
                        )}
                        <span className="font-mono font-semibold tabular-nums min-w-[70px] text-end">
                          {line !== null ? formatHalalas(line) : "—"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Mode 2: Custom Amount */}
          {creditMode === "amount" && (
            <div className="rounded-lg border border-border p-4 bg-background space-y-2">
              <label htmlFor="credit-note-amount" className="text-xs font-semibold block">
                {isAr
                  ? "مبلغ الإشعار الدائن شامل ضريبة القيمة المضافة 15% (ر.س) *"
                  : "Credit amount including 15% VAT (SAR) *"}
              </label>
              <div className="relative">
                <Input
                  id="credit-note-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={invoiceTotalHalalas / 100}
                  value={customAmount}
                  onChange={(e) => setCustomAmount(e.target.value)}
                  placeholder="0.00"
                  aria-invalid={customAmount.trim() !== "" && customAmountHalalas === null}
                  className="font-mono text-base font-semibold pe-12 tabular-nums"
                />
                <span className="absolute end-3 top-2.5 text-xs font-bold text-muted-foreground pointer-events-none">
                  {isAr ? "ر.س." : "SAR"}
                </span>
              </div>
              {customAmount.trim() !== "" && customAmountHalalas === null ? (
                <p className="text-[11px] text-destructive">
                  {isAr
                    ? "أدخل مبلغاً صحيحاً بخانتين عشريتين كحد أقصى."
                    : "Enter a valid amount with at most two decimals."}
                </p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  {isAr
                    ? "سيتم احتساب القيمة الأساسية وضريبة 15% تلقائياً وفقاً لقواعد هيئة الزكاة."
                    : "The net amount and 15% VAT are worked out automatically under ZATCA rules."}
                </p>
              )}
            </div>
          )}

          {isOverInvoiceTotal && (
            <p className="rounded-md bg-destructive/10 p-2.5 text-xs text-destructive">
              {isAr
                ? `مبلغ الإشعار الدائن (${formatHalalas(creditTotalHalalas)}) يتجاوز إجمالي الفاتورة (${formatHalalas(invoiceTotalHalalas)}).`
                : `The credit (${formatHalalas(creditTotalHalalas)}) is more than the invoice total (${formatHalalas(invoiceTotalHalalas)}).`}
            </p>
          )}

          {/* Reason Code Dropdown (Mandatory) */}
          <div className="space-y-1.5">
            <span
              id="credit-note-reason-code-label"
              className="text-xs font-semibold block text-foreground"
            >
              {isAr
                ? "سبب إصدار الإشعار الدائن (إلزامي وفقاً لـ ZATCA) *"
                : "Reason for the credit note (required by ZATCA) *"}
            </span>
            <div
              role="group"
              aria-labelledby="credit-note-reason-code-label"
              className="grid grid-cols-1 sm:grid-cols-2 gap-2"
            >
              {REASON_CODES.map((reason) => {
                const isSelected = reasonCode === reason.code;
                return (
                  <button
                    key={reason.code}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setReasonCode(reason.code)}
                    className={`flex flex-col items-start p-2.5 rounded-lg border text-start transition-all ${
                      isSelected
                        ? "border-primary bg-primary/5 ring-1 ring-primary"
                        : "border-border hover:bg-muted/30"
                    }`}
                  >
                    <div className="flex items-center justify-between w-full">
                      <span className="font-semibold text-xs text-foreground">
                        {isAr ? reason.labelAr : reason.labelEn}
                      </span>
                      {isSelected && <CheckCircle2 className="h-3.5 w-3.5 text-primary" />}
                    </div>
                    <span className="text-[10px] text-muted-foreground mt-0.5">
                      {isAr ? reason.descriptionAr : reason.descriptionEn}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Mandatory Reason Explanation Textarea */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="credit-note-reason" className="text-xs font-semibold text-foreground">
                {isAr
                  ? "شرح وتفاصيل السبب (إلزامي، 5 أحرف كحد أدنى) *"
                  : "Explain the reason (required, at least 5 characters) *"}
              </label>
              <span className={`text-[11px] font-mono ${isReasonValid ? "text-muted-foreground" : "text-destructive"}`}>
                {trimmedReasonLength} / {REASON_MAX_LENGTH}
              </span>
            </div>
            <Textarea
              id="credit-note-reason"
              rows={3}
              value={reasonExplanation}
              onChange={(e) => setReasonExplanation(e.target.value)}
              placeholder={
                isAr
                  ? "اكتب شرحاً وافياً لسبب إصدار الإشعار الدائن لمراجعته ضريبياً ومحاسبياً..."
                  : "Explain why this credit note is issued, for the tax and accounting review..."
              }
              className="text-xs resize-none"
              maxLength={REASON_MAX_LENGTH}
            />
            {!isReasonValid && reasonExplanation.length > 0 && (
              <p className="text-[11px] text-destructive">
                {isAr
                  ? "يجب ألا يقل شرح السبب عن 5 أحرف للامتثال للمعايير الرقابية."
                  : "The explanation needs at least 5 characters for the audit trail."}
              </p>
            )}
          </div>

          {/* Credit Note Financial Breakdown Summary */}
          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5 font-mono text-xs">
            <div className="flex items-center justify-between text-muted-foreground">
              <span>{isAr ? "المبلغ الخاضع للضريبة المسترد:" : "Net amount credited:"}</span>
              <span className="tabular-nums">{formatHalalas(creditSubtotalHalalas)}</span>
            </div>
            <div className="flex items-center justify-between text-muted-foreground">
              <span>{isAr ? "ضريبة القيمة المضافة المستردة 15%:" : "VAT credited (15%):"}</span>
              <span className="tabular-nums">{formatHalalas(creditVatHalalas)}</span>
            </div>
            <div className="flex items-center justify-between border-t border-border pt-1 font-bold text-sm text-foreground">
              <span>{isAr ? "إجمالي مبلغ الإشعار الدائن:" : "Credit note total:"}</span>
              <span className="tabular-nums text-amber-600 dark:text-amber-400">
                {formatHalalas(creditTotalHalalas)}
              </span>
            </div>
          </div>
        </fieldset>

        <DialogFooter className="gap-2 border-t border-border pt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={isSubmitting}
          >
            {isAr ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            type="button"
            onClick={handleIssueCreditNote}
            disabled={!canSubmit}
            className="gap-2 bg-amber-600 hover:bg-amber-700 text-white"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {isAr ? "جاري إصدار الإشعار الدائن..." : "Issuing credit note..."}
              </>
            ) : (
              <>
                <RotateCcw className="h-4 w-4" />
                {pending
                  ? isAr ? "إعادة المحاولة" : "Retry"
                  : isAr ? "تأكيد وإصدار الإشعار الدائن" : "Issue credit note"}{" "}
                ({formatHalalas(pending?.totalHalalas ?? creditTotalHalalas)})
              </>
            )}
          </Button>
        </DialogFooter>

        {approvalAttempt && (
          <SupervisorApprovalDialog
            open
            onOpenChange={handleApprovalOpenChange}
            message={t("billing.supervisorApproval.creditNoteOverLimit")}
            onApprove={handleApprove}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

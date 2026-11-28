"use client";

import { useEffect, useMemo, useState } from "react";
import {
  FileText,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Receipt,
  RotateCcw,
  ShieldAlert,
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

export type CreditNoteReasonCode =
  | "return"
  | "discount"
  | "error_correction"
  | "cancellation";

export interface InvoiceLineItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number | string;
  taxable?: boolean;
  total: number | string;
}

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
    items?: InvoiceLineItem[];
  };
  onCreditNoteSuccess?: () => void;
}

const REASON_CODES: Array<{
  code: CreditNoteReasonCode;
  labelAr: string;
  labelEn: string;
  description: string;
}> = [
  {
    code: "return",
    labelAr: "إرجاع أصناف أو أدوية",
    labelEn: "Goods / Medication Return",
    description: "إعادة الأدوية أو المستلزمات الطبية غير المستخدمة",
  },
  {
    code: "discount",
    labelAr: "خصم بعد البيع / تسوية سعر",
    labelEn: "Post-Sale Discount / Allowance",
    description: "منح خصم تجاري أو تعديل تسعير بعد إصدار الفاتورة",
  },
  {
    code: "error_correction",
    labelAr: "تصحيح خطأ بيانات أو تسعير بالفاتورة",
    labelEn: "Invoice Error Correction",
    description: "تعديل كمية زائدة، بند مكرر، أو سعر مسجل بالخطأ",
  },
  {
    code: "cancellation",
    labelAr: "إلغاء المعاملة بالكامل",
    labelEn: "Full Transaction Cancellation",
    description: "إلغاء الخدمة أو الزيارة البيطرية بالكامل",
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

function formatSar(amount: number | string | null | undefined): string {
  const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
  if (!Number.isFinite(n)) return "0.00 ر.س.";
  return `${n.toFixed(2)} ر.س.`;
}

export function CreditNoteDialog({
  open,
  onOpenChange,
  invoice,
  onCreditNoteSuccess,
}: CreditNoteDialogProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();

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
  const invoiceTotalNumber = useMemo(() => {
    const t = Number(invoice.total ?? 0);
    return Number.isFinite(t) ? t : 0;
  }, [invoice.total]);

  // Reset / init state when dialog opens
  useEffect(() => {
    if (open) {
      setIdempotencyKey(generateUuid());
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
  }, [open, invoiceItems]);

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

  // Financial calculations
  const { creditSubtotal, creditVat, creditTotal } = useMemo(() => {
    if (creditMode === "lines") {
      let subtotal = 0;
      let vat = 0;

      invoiceItems.forEach((item) => {
        const sel = selectedLines[item.id];
        if (sel?.selected && sel.quantity > 0) {
          const unitP = Number(item.unitPrice) || 0;
          const lineBase = unitP * sel.quantity;
          subtotal += lineBase;
          // Standard Saudi VAT is 15% if taxable
          if (item.taxable !== false) {
            vat += lineBase * 0.15;
          }
        }
      });

      return {
        creditSubtotal: subtotal,
        creditVat: vat,
        creditTotal: subtotal + vat,
      };
    } else {
      // Amount mode: assuming input is inclusive of 15% VAT
      const parsedTotal = parseFloat(customAmount);
      const total = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : 0;
      // Reverse 15% VAT: base = round(total / 1.15)
      const base = total / 1.15;
      const vat = total - base;
      return {
        creditSubtotal: base,
        creditVat: vat,
        creditTotal: total,
      };
    }
  }, [creditMode, invoiceItems, selectedLines, customAmount]);

  // Validation
  const isReasonValid = reasonExplanation.trim().length >= 5;
  const isAmountValid = creditTotal > 0 && creditTotal <= invoiceTotalNumber + 0.01;
  const canSubmit = isReasonValid && isAmountValid && !isSubmitting;

  const createSaudiCreditNote = trpc.saudiBilling.createCreditNote.useMutation();
  const applyAdjustmentMutation = trpc.billing.applyInvoiceAdjustment.useMutation();

  const handleIssueCreditNote = async () => {
    if (!canSubmit) return;

    setIsSubmitting(true);
    try {
      // Build detailed audit reason combining code and text
      const selectedReasonMeta = REASON_CODES.find((r) => r.code === reasonCode);
      const combinedReason = `[Credit Note - ${selectedReasonMeta?.labelAr} / ${selectedReasonMeta?.labelEn}]: ${reasonExplanation.trim()}`;

      // 1. Try saudiBilling.createCreditNote
      let handledViaSaudi = false;
      try {
        await createSaudiCreditNote.mutateAsync({
          invoiceId: invoice.id,
          reasonCode,
          reasonText: reasonExplanation.trim(),
          amount: creditTotal.toFixed(2),
          creditLines:
            creditMode === "lines"
              ? Object.entries(selectedLines)
                  .filter(([_, v]) => v.selected && v.quantity > 0)
                  .map(([lineId, v]) => ({
                    lineId,
                    quantity: v.quantity,
                  }))
              : undefined,
          idempotencyKey,
        });
        handledViaSaudi = true;
      } catch (e: any) {
        const code = e?.data?.code;
        if (code === "CONFLICT") {
          // Same idempotency key: this credit note was already issued.
          toast.info(
            isAr
              ? "تم إصدار هذا الإشعار الدائن مسبقاً (حماية من التكرار)"
              : "This credit note was already issued (duplicate protection)"
          );
          onOpenChange(false);
          return;
        }
        // A rejection (void/draft invoice, invalid lines, no permission) must be
        // shown, not bypassed by posting a plain credit adjustment instead.
        if (
          code === "BAD_REQUEST" ||
          code === "FORBIDDEN" ||
          code === "UNAUTHORIZED" ||
          code === "TOO_MANY_REQUESTS"
        ) {
          throw e;
        }
        console.warn("saudiBilling.createCreditNote error, trying fallback:", e);
      }

      // 2. Fallback to core applyInvoiceAdjustment if saudiBilling had an issue
      if (!handledViaSaudi) {
        await applyAdjustmentMutation.mutateAsync({
          invoiceId: invoice.id,
          operationId: idempotencyKey,
          type: "credit",
          amount: creditTotal.toFixed(2),
          reason: combinedReason,
        });
      }

      toast.success(
        isAr
          ? `تم إصدار الإشعار الدائن بنجاح بمبلغ ${formatSar(creditTotal)}`
          : `Credit note issued for ${creditTotal.toFixed(2)} SAR`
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
    } catch (err: any) {
      console.error("Failed to issue credit note:", err);
      toast.error(
        err?.message ||
          (isAr
            ? "فشل إصدار الإشعار الدائن. يرجى مراجعة المدخلات."
            : "Couldn't issue the credit note. Please check the details.")
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl border-border bg-card p-6 shadow-2xl text-start">
        <DialogHeader className="border-b border-border pb-4 space-y-1">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600">
                <RotateCcw className="h-5 w-5" />
              </div>
              <div>
                <DialogTitle className="text-xl font-bold font-heading">
                  إصدار إشعار دائن ضريبي / Issue Credit Note
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground">
                  إنشاء إشعار دائن مرتبط بالفاتورة الضريبية وفقاً لمتطلبات هيئة الزكاة والضريبة والجمارك (ZATCA)
                </DialogDescription>
              </div>
            </div>
            <Badge variant="outline" className="font-mono text-xs">
              {invoice.invoiceNumber || "فاتورة"}
            </Badge>
          </div>

          {/* Reference Info Banner */}
          <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-3 text-start">
            <div className="border-e border-border/60 pe-2">
              <span className="text-[11px] text-muted-foreground block">
                الفاتورة الأصلية
              </span>
              <span className="font-mono text-xs font-semibold">
                {invoice.invoiceNumber || invoice.id.slice(0, 8)}
              </span>
            </div>
            <div className="border-e border-border/60 pe-2">
              <span className="text-[11px] text-muted-foreground block">
                إجمالي الفاتورة
              </span>
              <span className="font-mono text-xs font-semibold tabular-nums">
                {formatSar(invoice.total)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-muted-foreground block">
                العميل
              </span>
              <span className="text-xs font-medium truncate block">
                {invoice.clientName || "—"}
              </span>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Legal Notice Alert */}
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-300">
            <Info className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              <strong>تنبيه نظامي:</strong> لا يجوز تعديل أو حذف بنود الفاتورة الضريبية بعد إصدارها. إصدار الإشعار الدائن ينشئ وثيقة ضريبية جديدة ومستقلة تعكس استرداد أو تعديل الضريبة (15% VAT).
            </div>
          </div>

          {/* Mode Switch: Line items vs Amount */}
          {invoiceItems.length > 0 && (
            <div className="flex items-center justify-between rounded-lg border border-border bg-background p-2">
              <span className="text-xs font-medium">طريقة تحديد المرتجع / الخصم:</span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant={creditMode === "lines" ? "default" : "outline"}
                  size="sm"
                  className="h-7 text-xs gap-1"
                  onClick={() => setCreditMode("lines")}
                >
                  <ListFilter className="h-3 w-3" />
                  تحديد بنود الفاتورة
                </Button>
                <Button
                  type="button"
                  variant={creditMode === "amount" ? "default" : "outline"}
                  size="sm"
                  className="h-7 text-xs gap-1"
                  onClick={() => setCreditMode("amount")}
                >
                  <Percent className="h-3 w-3" />
                  مبلغ مالي جزئي
                </Button>
              </div>
            </div>
          )}

          {/* Mode 1: Line Items Selection */}
          {creditMode === "lines" && invoiceItems.length > 0 && (
            <div className="rounded-lg border border-border overflow-hidden bg-background">
              <div className="bg-muted/40 px-3 py-2 text-xs font-semibold border-b border-border">
                اختر البنود والكميات المراد عكسها / Return Lines
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-border">
                {invoiceItems.map((item) => {
                  const sel = selectedLines[item.id] || { selected: false, quantity: 1 };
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
                            سعر الوحدة: {formatSar(item.unitPrice)} · الكمية الأصلية: {item.quantity}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        {sel.selected && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-muted-foreground">الكمية:</span>
                            <Input
                              type="number"
                              min="0.001"
                              step="1"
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
                          {sel.selected
                            ? formatSar(Number(item.unitPrice) * sel.quantity * (item.taxable !== false ? 1.15 : 1))
                            : "—"}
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
                مبلغ الإشعار الدائن شامل ضريبة القيمة المضافة 15% (SAR) *
              </label>
              <div className="relative">
                <Input
                  id="credit-note-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={invoiceTotalNumber}
                  value={customAmount}
                  onChange={(e) => setCustomAmount(e.target.value)}
                  placeholder="0.00"
                  className="font-mono text-base font-semibold pe-12 tabular-nums"
                />
                <span className="absolute end-3 top-2.5 text-xs font-bold text-muted-foreground pointer-events-none">
                  ر.س.
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                سيتم احتساب القيمة الأساسية وضريبة 15% تلقائياً وفقاً لقواعد هيئة الزكاة.
              </p>
            </div>
          )}

          {/* Reason Code Dropdown (Mandatory) */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold block text-foreground">
              سبب إصدار الإشعار الدائن (إلزامي وفقاً لـ ZATCA) *
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {REASON_CODES.map((reason) => {
                const isSelected = reasonCode === reason.code;
                return (
                  <button
                    key={reason.code}
                    type="button"
                    onClick={() => setReasonCode(reason.code)}
                    className={`flex flex-col items-start p-2.5 rounded-lg border text-start transition-all ${
                      isSelected
                        ? "border-primary bg-primary/5 ring-1 ring-primary"
                        : "border-border hover:bg-muted/30"
                    }`}
                  >
                    <div className="flex items-center justify-between w-full">
                      <span className="font-semibold text-xs text-foreground">
                        {reason.labelAr}
                      </span>
                      {isSelected && <CheckCircle2 className="h-3.5 w-3.5 text-primary" />}
                    </div>
                    <span className="text-[10px] text-muted-foreground mt-0.5">
                      {reason.labelEn}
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
                شرح وتفاصيل السبب (إلزامي، 5 أحرف كحد أدنى) *
              </label>
              <span className={`text-[11px] font-mono ${reasonExplanation.trim().length >= 5 ? "text-muted-foreground" : "text-destructive"}`}>
                {reasonExplanation.trim().length} / 500
              </span>
            </div>
            <Textarea
              id="credit-note-reason"
              rows={3}
              value={reasonExplanation}
              onChange={(e) => setReasonExplanation(e.target.value)}
              placeholder="اكتب شرحاً وافياً لسبب إصدار الإشعار الدائن لمراجعته ضريبياً ومحاسبياً..."
              className="text-xs resize-none"
              maxLength={500}
            />
            {!isReasonValid && reasonExplanation.length > 0 && (
              <p className="text-[11px] text-destructive">
                يجب ألا يقل شرح السبب عن 5 أحرف للامتثال للمعايير الرقابية.
              </p>
            )}
          </div>

          {/* Credit Note Financial Breakdown Summary */}
          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5 font-mono text-xs">
            <div className="flex items-center justify-between text-muted-foreground">
              <span>المبلغ الخاضع للضريبة المسترد (Subtotal):</span>
              <span className="tabular-nums">{formatSar(creditSubtotal)}</span>
            </div>
            <div className="flex items-center justify-between text-muted-foreground">
              <span>ضريبة القيمة المضافة المستردة 15% (VAT 15%):</span>
              <span className="tabular-nums">{formatSar(creditVat)}</span>
            </div>
            <div className="flex items-center justify-between border-t border-border pt-1 font-bold text-sm text-foreground">
              <span>إجمالي مبلغ الإشعار الدائن (Total Credit Note):</span>
              <span className="tabular-nums text-amber-600 dark:text-amber-400">
                {formatSar(creditTotal)}
              </span>
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2 border-t border-border pt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            إلغاء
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
                جاري إصدار الإشعار الدائن...
              </>
            ) : (
              <>
                <RotateCcw className="h-4 w-4" />
                تأكيد وإصدار الإشعار الدائن ({formatSar(creditTotal)})
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useEffect, useId, useMemo, useState } from "react";
import {
  Banknote,
  CreditCard,
  Building2,
  Smartphone,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Split,
  Receipt,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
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

export type SaudiPaymentMethod =
  | "cash"
  | "mada"
  | "credit_card"
  | "bank_transfer"
  | "electronic_provider";

export interface PaymentLeg {
  id: string;
  method: SaudiPaymentMethod;
  amount: string;
  transactionRef: string;
  notes: string;
}

export interface PaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: {
    id: string;
    invoiceNumber?: string | null;
    total: string | number | null;
    paidAmount: string | number | null;
    balanceDue: string | number | null;
    clientName?: string | null;
    currency?: string;
  };
  onPaymentSuccess?: () => void;
}

const PAYMENT_METHODS_CONFIG: Array<{
  id: SaudiPaymentMethod;
  labelAr: string;
  labelEn: string;
  icon: typeof Banknote;
  descriptionAr: string;
}> = [
  {
    id: "cash",
    labelAr: "نقدي",
    labelEn: "Cash",
    icon: Banknote,
    descriptionAr: "استلام نقدي مباشر في العيادة",
  },
  {
    id: "mada",
    labelAr: "بطاقة مدى",
    labelEn: "Mada Debit",
    icon: CreditCard,
    descriptionAr: "شبكة مدى للمدفوعات عبر أجهزة نقاط البيع",
  },
  {
    id: "credit_card",
    labelAr: "بطاقة ائتمان",
    labelEn: "Credit Card",
    icon: CreditCard,
    descriptionAr: "فيزا / ماستركارد",
  },
  {
    id: "bank_transfer",
    labelAr: "تحويل بنكي",
    labelEn: "Bank Transfer",
    icon: Building2,
    descriptionAr: "تحويل مباشر إلى الحساب البنكي للعيادة",
  },
  {
    id: "electronic_provider",
    labelAr: "محفظة STC Pay",
    labelEn: "STC Pay / E-Wallet",
    icon: Smartphone,
    descriptionAr: "محفظة رقمية أو بوابة دفع إلكترونية",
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

function isRejection(e: any): boolean {
  const code = e?.data?.code;
  return (
    code === "BAD_REQUEST" ||
    code === "FORBIDDEN" ||
    code === "UNAUTHORIZED" ||
    code === "TOO_MANY_REQUESTS"
  );
}

export function formatSar(amount: number | string | null | undefined): string {
  const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
  if (!Number.isFinite(n)) return "0.00 ر.س.";
  return `${n.toFixed(2)} ر.س.`;
}

export function PaymentDialog({
  open,
  onOpenChange,
  invoice,
  onPaymentSuccess,
}: PaymentDialogProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const money = (amount: number | string | null | undefined) => {
    if (isAr) return formatSar(amount);
    const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
    return `${(Number.isFinite(n) ? n : 0).toFixed(2)} SAR`;
  };
  const utils = trpc.useUtils();
  const numericBalanceDue = useMemo(() => {
    const b = Number(invoice.balanceDue ?? 0);
    return Number.isFinite(b) && b > 0 ? b : 0;
  }, [invoice.balanceDue]);

  const [isSplit, setIsSplit] = useState(false);
  const [singleMethod, setSingleMethod] = useState<SaudiPaymentMethod>("mada");
  const [singleAmount, setSingleAmount] = useState<string>("");
  const [singleRef, setSingleRef] = useState<string>("");
  const [singleNotes, setSingleNotes] = useState<string>("");

  const [legs, setLegs] = useState<PaymentLeg[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Initialize form when opening
  useEffect(() => {
    if (open) {
      setIdempotencyKey(generateUuid());
      setErrorMessage(null);
      setIsSubmitting(false);
      setIsSplit(false);
      setSingleMethod("mada");
      setSingleRef("");
      setSingleNotes("");
      const initialAmount = numericBalanceDue > 0 ? numericBalanceDue.toFixed(2) : "";
      setSingleAmount(initialAmount);

      // Default split legs with two entries
      const half1 = (numericBalanceDue / 2).toFixed(2);
      const half2 = (numericBalanceDue - Number(half1)).toFixed(2);
      setLegs([
        {
          id: generateUuid(),
          method: "cash",
          amount: half1,
          transactionRef: "",
          notes: "",
        },
        {
          id: generateUuid(),
          method: "mada",
          amount: half2,
          transactionRef: "",
          notes: "",
        },
      ]);
    }
  }, [open, numericBalanceDue]);

  // Calculation of totals
  const totalAllocated = useMemo(() => {
    if (!isSplit) {
      const val = parseFloat(singleAmount);
      return Number.isFinite(val) ? val : 0;
    }
    return legs.reduce((sum, leg) => {
      const val = parseFloat(leg.amount);
      return sum + (Number.isFinite(val) ? val : 0);
    }, 0);
  }, [isSplit, singleAmount, legs]);

  // Rounded to halalas so float noise (e.g. 50.1 + 49.9) never shows a phantom remainder.
  const remainingToBalance = useMemo(() => {
    return Math.max(0, Math.round((numericBalanceDue - totalAllocated) * 100) / 100);
  }, [numericBalanceDue, totalAllocated]);

  const isOverBalance = totalAllocated > numericBalanceDue + 0.009;

  // Validation
  const isValid = useMemo(() => {
    if (totalAllocated <= 0) return false;
    if (isOverBalance) return false;

    if (!isSplit) {
      const amt = parseFloat(singleAmount);
      if (!Number.isFinite(amt) || amt <= 0) return false;
      // Electronic payments require transaction reference
      if (
        (singleMethod === "mada" ||
          singleMethod === "credit_card" ||
          singleMethod === "bank_transfer") &&
        singleRef.trim().length === 0
      ) {
        // Warning, but allow proceed if notes exist
      }
      return true;
    }

    // Split validation
    if (legs.length === 0) return false;
    for (const leg of legs) {
      const amt = parseFloat(leg.amount);
      if (!Number.isFinite(amt) || amt <= 0) return false;
    }
    return true;
  }, [totalAllocated, isOverBalance, isSplit, singleAmount, singleMethod, singleRef, legs]);

  // Quick Preset Handlers
  const handleSetPreset = (fraction: number) => {
    const amt = (numericBalanceDue * fraction).toFixed(2);
    if (!isSplit) {
      setSingleAmount(amt);
    } else if (legs.length > 0) {
      // Split in halalas and give the remainder to the last leg, so e.g. 100.00
      // over 3 legs is 33.33 + 33.33 + 33.34 instead of leaving 0.01 unpaid.
      const totalHalalas = Math.round(Number(amt) * 100);
      const perLegHalalas = Math.floor(totalHalalas / legs.length);
      setLegs(
        legs.map((l, i) => ({
          ...l,
          amount: (
            (i === legs.length - 1
              ? totalHalalas - perLegHalalas * (legs.length - 1)
              : perLegHalalas) / 100
          ).toFixed(2),
        }))
      );
    }
  };

  // Split Legs Handlers
  const handleAddLeg = () => {
    const remaining = Math.max(0, numericBalanceDue - totalAllocated);
    setLegs((prev) => [
      ...prev,
      {
        id: generateUuid(),
        method: "credit_card",
        amount: remaining > 0 ? remaining.toFixed(2) : "0.00",
        transactionRef: "",
        notes: "",
      },
    ]);
  };

  const handleRemoveLeg = (id: string) => {
    if (legs.length <= 1) return;
    setLegs((prev) => prev.filter((l) => l.id !== id));
  };

  const handleUpdateLeg = (
    id: string,
    field: keyof PaymentLeg,
    value: string
  ) => {
    setLegs((prev) =>
      prev.map((l) => (l.id === id ? { ...l, [field]: value } : l))
    );
  };

  // Map UI method to valid backend enum for Saudi billing
  const mapToSaudiBackendMethod = (
    m: SaudiPaymentMethod
  ): "cash" | "credit_card" | "debit_card" | "bank_transfer" | "electronic_provider" => {
    if (m === "mada") return "debit_card";
    return m;
  };

  // Map to legacy / core payment method for fallback
  const mapToCoreMethod = (
    m: SaudiPaymentMethod
  ): "cash" | "credit_card" | "debit_card" | "other" | "online" => {
    switch (m) {
      case "cash":
        return "cash";
      case "mada":
        return "debit_card";
      case "credit_card":
        return "credit_card";
      case "bank_transfer":
        return "other";
      case "electronic_provider":
        return "online";
    }
  };

  const recordSaudiPayment = trpc.saudiBilling.recordPayment.useMutation();
  const recordCorePayment = trpc.billing.recordPayment.useMutation();

  const handleSubmit = async () => {
    if (!isValid || isSubmitting) return;

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      if (!isSplit) {
        const amtNumber = parseFloat(singleAmount);
        const mappedMethod = mapToCoreMethod(singleMethod);
        const refNote = singleRef.trim()
          ? `[Ref: ${singleRef.trim()}] ${singleNotes.trim()}`
          : singleNotes.trim();

        try {
          await recordSaudiPayment.mutateAsync({
            invoiceId: invoice.id,
            amount: amtNumber.toFixed(2),
            paymentMethod: mapToSaudiBackendMethod(singleMethod),
            transactionRef: singleRef.trim() || undefined,
            notes: singleNotes.trim() || undefined,
            idempotencyKey,
          });
        } catch (e: any) {
          // A rejection (e.g. amount over the balance, no permission) must be
          // shown, not bypassed by recording through the core ledger instead.
          if (isRejection(e)) throw e;
          if (e?.data?.code === "CONFLICT") {
            toast.info(
              isAr
                ? "تم معالجة هذه الدفعة مسبقاً (حماية من التكرار)"
                : "This payment was already recorded (duplicate protection)"
            );
            onOpenChange(false);
            return;
          }
          // Fallback to core if saudiBilling threw error
          await recordCorePayment.mutateAsync({
            invoiceId: invoice.id,
            operationId: idempotencyKey,
            amount: amtNumber.toFixed(2),
            method: mappedMethod,
            notes: refNote || undefined,
          });
        }

        const methodConfig = PAYMENT_METHODS_CONFIG.find((m) => m.id === singleMethod);
        toast.success(
          isAr
            ? `تم تسجيل الدفعة بنجاح بمبلغ ${money(amtNumber)} (${methodConfig?.labelAr})`
            : `Payment of ${money(amtNumber)} recorded (${methodConfig?.labelEn})`
        );
      } else {
        // Multi-leg split payment execution
        for (let i = 0; i < legs.length; i++) {
          const leg = legs[i];
          const legAmt = parseFloat(leg.amount);
          if (!Number.isFinite(legAmt) || legAmt <= 0) continue;

          // Keyed by the leg itself, not its position: removing or reordering
          // legs between retries must not make a different leg reuse a key.
          const legIdemp = `${idempotencyKey}-leg-${leg.id}`;
          try {
            await recordSaudiPayment.mutateAsync({
              invoiceId: invoice.id,
              amount: legAmt.toFixed(2),
              paymentMethod: mapToSaudiBackendMethod(leg.method),
              transactionRef: leg.transactionRef.trim() || undefined,
              notes: leg.notes.trim() || undefined,
              idempotencyKey: legIdemp,
            });
          } catch (e: any) {
            // An identical retry of a recorded leg succeeds on the server. A
            // CONFLICT means this leg was already recorded with a different
            // amount or method: stop instead of silently skipping it, and never
            // fall back to the core ledger (that would record it twice).
            if (e?.data?.code === "CONFLICT") {
              throw new Error(
                isAr
                  ? `الدفعة ${i + 1} سُجّلت سابقاً بمبلغ أو طريقة مختلفة. أغلق النافذة وراجع دفعات الفاتورة قبل المتابعة.`
                  : `Payment ${i + 1} was already recorded with a different amount or method. Close this dialog and check the invoice payments before continuing.`
              );
            }
            if (isRejection(e)) throw e;
            const mappedMethod = mapToCoreMethod(leg.method);
            const legNote = `[Split ${i + 1}/${legs.length}] ${
              leg.transactionRef ? `Ref: ${leg.transactionRef}` : ""
            } ${leg.notes}`.trim();
            await recordCorePayment.mutateAsync({
              invoiceId: invoice.id,
              operationId: leg.id,
              amount: legAmt.toFixed(2),
              method: mappedMethod,
              notes: legNote || undefined,
            });
          }
        }

        toast.success(
          isAr
            ? `تم تسجيل الدفعات المجزأة بنجاح بإجمالي ${money(totalAllocated)}`
            : `Split payments recorded, total ${money(totalAllocated)}`
        );
      }

      // Invalidate relevant queries
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate({ id: invoice.id });
      utils.billing.arSummary.invalidate();
      utils.billing.listPayments.invalidate({ invoiceId: invoice.id });
      utils.saudiBilling.getPaymentLedger.invalidate({ invoiceId: invoice.id });
      utils.saudiBilling.listInvoices.invalidate();
      utils.saudiBilling.getInvoice.invalidate({ id: invoice.id });

      onPaymentSuccess?.();
      onOpenChange(false);
    } catch (err: any) {
      console.error("Failed to record payment:", err);
      const msg =
        err?.message ||
        (isAr ? "فشل تسجيل الدفعة. يرجى المحاولة مرة أخرى." : "Couldn't record the payment. Please try again.");
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl border-border bg-card p-6 shadow-2xl text-start">
        <DialogHeader className="space-y-2 border-b border-border pb-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Receipt className="h-5 w-5" />
              </div>
              <div>
                <DialogTitle className="text-xl font-bold font-heading">
                  {isAr ? "تسجيل دفعة جديدة" : "Record payment"}
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground">
                  {isAr
                    ? "تحصيل وإيداع مدفوعات الفواتير مع دعم الدفع المجزأ وحماية عدم التكرار"
                    : "Collect invoice payments, with split payments and duplicate protection"}
                </DialogDescription>
              </div>
            </div>
            <Badge variant="outline" className="font-mono text-xs">
              {invoice.invoiceNumber || (isAr ? "فاتورة" : "Invoice")}
            </Badge>
          </div>

          {/* Invoice Financial Summary Banner */}
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-3 text-center sm:text-start">
            <div className="border-e border-border/60 pe-2">
              <span className="text-[11px] text-muted-foreground block">
                {isAr ? "إجمالي الفاتورة" : "Invoice total"}
              </span>
              <span className="font-mono text-sm font-semibold tabular-nums">
                {money(invoice.total)}
              </span>
            </div>
            <div className="border-e border-border/60 pe-2">
              <span className="text-[11px] text-muted-foreground block">
                {isAr ? "المدفوع سابقاً" : "Already paid"}
              </span>
              <span className="font-mono text-sm font-semibold tabular-nums text-emerald-600">
                {money(invoice.paidAmount)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-muted-foreground block">
                {isAr ? "الرصيد المستحق" : "Balance due"}
              </span>
              <span className="font-mono text-sm font-bold tabular-nums text-primary">
                {money(numericBalanceDue)}
              </span>
            </div>
          </div>
        </DialogHeader>

        {errorMessage && (
          <div className="flex items-center gap-2 rounded-md border border-destructive/20 bg-destructive/10 p-3 text-xs text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="space-y-4 py-2">
          {/* Payment Type Selection (Single vs Split) */}
          <div className="flex items-center justify-between rounded-lg border border-border bg-background p-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-medium">{isAr ? "طريقة السداد:" : "Payment type:"}</span>
              <span className="text-muted-foreground">
                {isSplit
                  ? isAr
                    ? "دفع مجزأ عبر عدة قنوات"
                    : "Split across several methods"
                  : isAr
                    ? "سداد بقناة واحدة"
                    : "Single method"}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant={!isSplit ? "default" : "outline"}
                size="sm"
                className="h-7 text-xs"
                onClick={() => setIsSplit(false)}
              >
                {isAr ? "دفعة واحدة" : "Single payment"}
              </Button>
              <Button
                type="button"
                variant={isSplit ? "default" : "outline"}
                size="sm"
                className="h-7 text-xs gap-1"
                onClick={() => setIsSplit(true)}
              >
                <Split className="h-3 w-3" />
                {isAr ? "دفع مجزأ" : "Split payment"}
              </Button>
            </div>
          </div>

          {/* Preset Buttons */}
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{isAr ? "تعبئة سريعة:" : "Quick fill:"}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 text-xs px-2"
              onClick={() => handleSetPreset(1)}
            >
              {isAr ? "كامل المستحق (100%)" : "Full balance (100%)"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 text-xs px-2"
              onClick={() => handleSetPreset(0.5)}
            >
              {isAr ? "النصف (50%)" : "Half (50%)"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 text-xs px-2"
              onClick={() => handleSetPreset(0.25)}
            >
              {isAr ? "الربع (25%)" : "Quarter (25%)"}
            </Button>
          </div>

          {!isSplit ? (
            /* Single Payment Form */
            <div className="space-y-4 rounded-lg border border-border p-4 bg-background">
              {/* Method Selector Cards */}
              <div>
                <label className="text-xs font-medium text-foreground block mb-2">
                  {isAr ? "وسيلة الدفع" : "Payment method"}
                </label>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {PAYMENT_METHODS_CONFIG.map((method) => {
                    const Icon = method.icon;
                    const isSelected = singleMethod === method.id;
                    return (
                      <button
                        key={method.id}
                        type="button"
                        onClick={() => setSingleMethod(method.id)}
                        className={`flex flex-col items-start rounded-lg border p-2.5 text-start transition-all ${
                          isSelected
                            ? "border-primary bg-primary/5 ring-1 ring-primary"
                            : "border-border hover:border-border/80 hover:bg-muted/40"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 w-full justify-between">
                          <Icon className={`h-4 w-4 ${isSelected ? "text-primary" : "text-muted-foreground"}`} />
                          {isSelected && (
                            <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
                          )}
                        </div>
                        <span className="mt-1 font-semibold text-xs leading-none">
                          {isAr ? method.labelAr : method.labelEn}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Amount and Ref */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="billing-payment-amount" className="text-xs font-medium text-foreground block mb-1">
                    {isAr ? "المبلغ بالريال السعودي *" : "Amount (SAR) *"}
                  </label>
                  <div className="relative">
                    <Input
                      id="billing-payment-amount"
                      type="number"
                      step="0.01"
                      min="0.01"
                      max={numericBalanceDue}
                      value={singleAmount}
                      onChange={(e) => setSingleAmount(e.target.value)}
                      placeholder="0.00"
                      className="font-mono text-base font-semibold pe-12 tabular-nums"
                    />
                    <span className="absolute end-3 top-2.5 text-xs font-bold text-muted-foreground pointer-events-none">
                      {isAr ? "ر.س." : "SAR"}
                    </span>
                  </div>
                </div>

                <div>
                  <label htmlFor="billing-payment-ref" className="text-xs font-medium text-foreground block mb-1">
                    {isAr ? "رقم العملية / المرجع" : "Transaction reference #"}
                  </label>
                  <Input
                    id="billing-payment-ref"
                    type="text"
                    value={singleRef}
                    onChange={(e) => setSingleRef(e.target.value)}
                    placeholder={isAr ? "رقم إيصال مدى، البطاقة، أو الحوالة" : "mada, card or transfer receipt number"}
                    className="text-xs font-mono"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="billing-payment-notes" className="text-xs font-medium text-foreground block mb-1">
                  {isAr ? "ملاحظات إضافية (اختياري)" : "Notes (optional)"}
                </label>
                <Input
                  id="billing-payment-notes"
                  type="text"
                  value={singleNotes}
                  onChange={(e) => setSingleNotes(e.target.value)}
                  placeholder={isAr ? "ملاحظات حول التحصيل أو اسم الدافع..." : "Notes about the payment or payer name..."}
                  className="text-xs"
                />
              </div>
            </div>
          ) : (
            /* Split Payment Form */
            <div className="space-y-3 rounded-lg border border-border p-4 bg-background">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">
                  {isAr ? "توزيع أجزاء الدفعة" : "Payment splits"}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleAddLeg}
                  className="h-7 text-xs gap-1"
                >
                  <Plus className="h-3 w-3" />
                  {isAr ? "إضافة طريقة أخرى" : "Add another method"}
                </Button>
              </div>

              <div className="space-y-2">
                {legs.map((leg, idx) => (
                  <div
                    key={leg.id}
                    className="flex flex-col sm:flex-row items-center gap-2 rounded-lg border border-border/80 bg-muted/20 p-2 text-xs"
                  >
                    <div className="w-full sm:w-1/3">
                      <select
                        value={leg.method}
                        onChange={(e) =>
                          handleUpdateLeg(
                            leg.id,
                            "method",
                            e.target.value as SaudiPaymentMethod
                          )
                        }
                        aria-label={isAr ? `وسيلة الدفع ${idx + 1}` : `Payment ${idx + 1} method`}
                        className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-xs shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
                      >
                        {PAYMENT_METHODS_CONFIG.map((m) => (
                          <option key={m.id} value={m.id}>
                            {isAr ? m.labelAr : m.labelEn}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="relative w-full sm:w-1/3">
                      <Input
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={leg.amount}
                        onChange={(e) =>
                          handleUpdateLeg(leg.id, "amount", e.target.value)
                        }
                        placeholder="0.00"
                        aria-label={isAr ? `مبلغ الدفعة ${idx + 1}` : `Payment ${idx + 1} amount`}
                        className="h-8 font-mono text-xs tabular-nums pe-10"
                      />
                      <span className="absolute end-2 top-2 text-[10px] text-muted-foreground font-bold">
                        {isAr ? "ر.س" : "SAR"}
                      </span>
                    </div>

                    <div className="w-full sm:w-1/3">
                      <Input
                        type="text"
                        value={leg.transactionRef}
                        onChange={(e) =>
                          handleUpdateLeg(leg.id, "transactionRef", e.target.value)
                        }
                        placeholder={isAr ? "المرجع / إيصال" : "Reference / receipt"}
                        aria-label={isAr ? `مرجع الدفعة ${idx + 1}` : `Payment ${idx + 1} reference`}
                        className="h-8 text-xs font-mono"
                      />
                    </div>

                    {legs.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => handleRemoveLeg(leg.id)}
                        aria-label={isAr ? `حذف الدفعة ${idx + 1}` : `Remove payment ${idx + 1}`}
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>

              {/* Split Summary Bar */}
              <div className="flex items-center justify-between rounded-md bg-muted/50 p-2 text-xs font-mono">
                <div>
                  <span className="text-muted-foreground">{isAr ? "المجموع الموزع: " : "Allocated: "}</span>
                  <span className="font-bold text-foreground">
                    {money(totalAllocated)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">{isAr ? "المتبقي: " : "Remaining: "}</span>
                  <span
                    className={`font-bold ${
                      remainingToBalance === 0
                        ? "text-emerald-600"
                        : "text-amber-600"
                    }`}
                  >
                    {money(remainingToBalance)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {isOverBalance && (
            <div className="flex items-center gap-2 rounded-md bg-destructive/10 p-2.5 text-xs text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                {isAr
                  ? `المبلغ المدخل (${money(totalAllocated)}) يتجاوز الرصيد المستحق للفاتورة (${money(numericBalanceDue)}).`
                  : `The amount entered (${money(totalAllocated)}) is more than the balance due (${money(numericBalanceDue)}).`}
              </span>
            </div>
          )}

          {/* Idempotency & Compliance Audit Token */}
          <div className="flex items-center justify-between text-[11px] text-muted-foreground border-t border-border pt-2">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
              <span>{isAr ? "محمي برقم معاملة فريد ضد التكرار" : "Protected against duplicate submission"}</span>
            </div>
            <span className="font-mono text-[10px] text-muted-foreground/80">
              {idempotencyKey.slice(0, 18)}...
            </span>
          </div>
        </div>

        <DialogFooter className="gap-2 border-t border-border pt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            {isAr ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={!isValid || isSubmitting}
            className="gap-2"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {isAr ? "جاري تسجيل الدفعة..." : "Recording payment..."}
              </>
            ) : (
              <>
                <CheckCircle2 className="h-4 w-4" />
                {isAr ? "تأكيد تسجيل الدفعة" : "Record payment"} ({money(totalAllocated)})
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

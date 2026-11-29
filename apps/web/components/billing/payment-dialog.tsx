"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
import {
  halalasToSarString,
  moneyToHalalas,
  parseSarInputToHalalas,
  splitHalalas,
} from "./billing-money";
import {
  createPendingAttempts,
  InvoiceSubmitError,
  submitLegs,
  unknownOutcomeMessage,
} from "./billing-submit";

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

interface PaymentAttempt {
  idempotencyKey: string;
  isSplit: boolean;
  singleMethod: SaudiPaymentMethod;
  singleAmount: string;
  singleRef: string;
  singleNotes: string;
  legs: PaymentLeg[];
  recordedLegIds: string[];
  openingBalanceHalalas: number;
}

const pendingPayments = createPendingAttempts<PaymentAttempt>();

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
  const currentBalanceHalalas = Math.max(0, moneyToHalalas(invoice.balanceDue));

  const [isSplit, setIsSplit] = useState(false);
  const [singleMethod, setSingleMethod] = useState<SaudiPaymentMethod>("mada");
  const [singleAmount, setSingleAmount] = useState<string>("");
  const [singleRef, setSingleRef] = useState<string>("");
  const [singleNotes, setSingleNotes] = useState<string>("");

  const [legs, setLegs] = useState<PaymentLeg[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Balance when the dialog opened. Validation compares against this snapshot
  // so a background refetch (or a partly recorded split) cannot move the goal
  // posts while the cashier is still entering legs.
  const [openingBalanceHalalas, setOpeningBalanceHalalas] = useState(0);
  // Split legs the server already accepted in this dialog session. A retry
  // after a mid-way failure skips them instead of sending them again.
  const [recordedLegIds, setRecordedLegIds] = useState<string[]>([]);
  // "unknown": the attempt may be recorded, only an unchanged resend is allowed.
  // "conflict": the key is recorded with other details, nothing may be resent.
  const [outcome, setOutcome] = useState<"unknown" | "conflict" | null>(null);
  const wasOpenRef = useRef(false);

  // Initialize the form only when the dialog opens. Re-running this on every
  // balance change minted a new idempotency key and wiped the entered legs
  // whenever the invoice refetched in the background.
  useEffect(() => {
    const unresolved = pendingPayments.get(invoice.id);
    if (open && !wasOpenRef.current && unresolved) {
      setIdempotencyKey(unresolved.idempotencyKey);
      setIsSplit(unresolved.isSplit);
      setSingleMethod(unresolved.singleMethod);
      setSingleAmount(unresolved.singleAmount);
      setSingleRef(unresolved.singleRef);
      setSingleNotes(unresolved.singleNotes);
      setLegs(unresolved.legs);
      setRecordedLegIds(unresolved.recordedLegIds);
      setOpeningBalanceHalalas(unresolved.openingBalanceHalalas);
      setIsSubmitting(false);
      setOutcome("unknown");
      setErrorMessage(unknownOutcomeMessage(isAr));
    } else if (open && !wasOpenRef.current) {
      setOutcome(null);
      const balance = currentBalanceHalalas;
      setOpeningBalanceHalalas(balance);
      setRecordedLegIds([]);
      setIdempotencyKey(generateUuid());
      setErrorMessage(null);
      setIsSubmitting(false);
      setIsSplit(false);
      setSingleMethod("mada");
      setSingleRef("");
      setSingleNotes("");
      setSingleAmount(balance > 0 ? halalasToSarString(balance) : "");

      // Default split legs with two entries that add up to the balance exactly.
      const [half1 = 0, half2 = 0] = splitHalalas(balance, 2);
      setLegs([
        {
          id: generateUuid(),
          method: "cash",
          amount: halalasToSarString(half1),
          transactionRef: "",
          notes: "",
        },
        {
          id: generateUuid(),
          method: "mada",
          amount: halalasToSarString(half2),
          transactionRef: "",
          notes: "",
        },
      ]);
    }
    wasOpenRef.current = open;
  }, [open, currentBalanceHalalas, invoice.id, isAr]);

  // Totals in integer halalas: a typed amount with more than two decimals is
  // invalid rather than silently rounded.
  const singleAmountHalalas = parseSarInputToHalalas(singleAmount);
  const legHalalas = useMemo(
    () => legs.map((leg) => parseSarInputToHalalas(leg.amount)),
    [legs]
  );
  const totalAllocatedHalalas = isSplit
    ? legHalalas.reduce<number>((sum, h) => sum + (h ?? 0), 0)
    : singleAmountHalalas ?? 0;
  const totalAllocated = totalAllocatedHalalas / 100;
  const remainingHalalas = Math.max(0, openingBalanceHalalas - totalAllocatedHalalas);
  const remainingToBalance = remainingHalalas / 100;
  const isOverBalance = totalAllocatedHalalas > openingBalanceHalalas;
  const numericBalanceDue = openingBalanceHalalas / 100;

  // Validation
  const isValid = useMemo(() => {
    if (totalAllocatedHalalas <= 0) return false;
    if (isOverBalance) return false;

    if (!isSplit) {
      return singleAmountHalalas !== null && singleAmountHalalas > 0;
    }

    // Split validation: every leg needs a positive, two-decimal amount.
    if (legHalalas.length === 0) return false;
    return legHalalas.every((h) => h !== null && h > 0);
  }, [totalAllocatedHalalas, isOverBalance, isSplit, singleAmountHalalas, legHalalas]);

  // Card and transfer payments are reconciled against the terminal or bank
  // statement, so nudge for the reference (not required: cash has none).
  const singleRefMissing =
    !isSplit &&
    (singleMethod === "mada" ||
      singleMethod === "credit_card" ||
      singleMethod === "bank_transfer") &&
    singleRef.trim().length === 0;

  // Quick Preset Handlers
  const handleSetPreset = (fraction: number) => {
    const targetHalalas = Math.round(openingBalanceHalalas * fraction);
    if (!isSplit) {
      setSingleAmount(halalasToSarString(targetHalalas));
    } else if (legs.length > 0 && recordedLegIds.length === 0) {
      // Split in halalas and give the remainder to the last leg, so e.g. 100.00
      // over 3 legs is 33.33 + 33.33 + 33.34 instead of leaving 0.01 unpaid.
      const parts = splitHalalas(targetHalalas, legs.length);
      setLegs(
        legs.map((l, i) => ({
          ...l,
          amount: halalasToSarString(parts[i] ?? 0),
        }))
      );
    }
  };

  // Split Legs Handlers
  const handleAddLeg = () => {
    setLegs((prev) => [
      ...prev,
      {
        id: generateUuid(),
        method: "credit_card",
        amount: halalasToSarString(remainingHalalas),
        transactionRef: "",
        notes: "",
      },
    ]);
  };

  const handleRemoveLeg = (id: string) => {
    if (legs.length <= 1 || recordedLegIds.includes(id)) return;
    setLegs((prev) => prev.filter((l) => l.id !== id));
  };

  const handleUpdateLeg = (
    id: string,
    field: keyof PaymentLeg,
    value: string
  ) => {
    // A leg the server already recorded is locked: changing it would make the
    // retry conflict with the payment that already exists.
    if (recordedLegIds.includes(id)) return;
    setLegs((prev) =>
      prev.map((l) => (l.id === id ? { ...l, [field]: value } : l))
    );
  };

  const invalidateInvoiceQueries = () => {
    utils.billing.listInvoices.invalidate();
    utils.billing.getInvoice.invalidate({ id: invoice.id });
    utils.billing.arSummary.invalidate();
    utils.billing.listPayments.invalidate({ invoiceId: invoice.id });
    utils.saudiBilling.getPaymentLedger.invalidate({ invoiceId: invoice.id });
    utils.saudiBilling.listInvoices.invalidate();
    utils.saudiBilling.getInvoice.invalidate({ id: invoice.id });
  };

  // Closing mid-request would hide the outcome of a payment that may already
  // be on the ledger.
  const handleOpenChange = (next: boolean) => {
    if (!next && isSubmitting) return;
    onOpenChange(next);
  };

  // Map UI method to valid backend enum for Saudi billing
  const mapToSaudiBackendMethod = (
    m: SaudiPaymentMethod
  ): "cash" | "credit_card" | "debit_card" | "bank_transfer" | "electronic_provider" => {
    if (m === "mada") return "debit_card";
    return m;
  };

  const recordSaudiPayment = trpc.saudiBilling.recordPayment.useMutation();

  const handleSubmit = async () => {
    if (isSubmitting || outcome === "conflict") return;
    if (!isValid && outcome !== "unknown") return;

    setIsSubmitting(true);
    setErrorMessage(null);
    const recorded = [...recordedLegIds];
    const saveAttempt = () =>
      pendingPayments.set(invoice.id, {
        idempotencyKey,
        isSplit,
        singleMethod,
        singleAmount,
        singleRef,
        singleNotes,
        legs,
        recordedLegIds: [...recorded],
        openingBalanceHalalas,
      });
    const payloadFor = (leg: PaymentLeg, key: string) => ({
      invoiceId: invoice.id,
      amount: halalasToSarString(parseSarInputToHalalas(leg.amount) ?? 0),
      paymentMethod: mapToSaudiBackendMethod(leg.method),
      transactionRef: leg.transactionRef.trim() || undefined,
      notes: leg.notes.trim() || undefined,
      idempotencyKey: key,
    });
    // Split legs are keyed by the leg itself, not its position: removing or
    // reordering legs between retries must not make another leg reuse a key.
    const submitted = isSplit
      ? legs.map((leg) => ({
          id: leg.id,
          payload: payloadFor(leg, `${idempotencyKey}-leg-${leg.id}`),
        }))
      : [
          {
            id: idempotencyKey,
            payload: payloadFor(
              {
                id: idempotencyKey,
                method: singleMethod,
                amount: singleAmount,
                transactionRef: singleRef,
                notes: singleNotes,
              },
              idempotencyKey
            ),
          },
        ];

    // Saved before sending: closing or unmounting mid-request keeps the key.
    saveAttempt();
    try {
      await submitLegs({
        legs: submitted,
        recordedIds: recordedLegIds,
        priorUnknown: outcome === "unknown",
        send: (payload) => recordSaudiPayment.mutateAsync(payload),
        onRecorded: (id) => {
          recorded.push(id);
          setRecordedLegIds([...recorded]);
          saveAttempt();
        },
      });
      pendingPayments.clear(invoice.id);
      setOutcome(null);

      const methodConfig = PAYMENT_METHODS_CONFIG.find((m) => m.id === singleMethod);
      toast.success(
        isSplit
          ? isAr
            ? `تم تسجيل الدفعات المجزأة بنجاح بإجمالي ${money(totalAllocated)}`
            : `Split payments recorded, total ${money(totalAllocated)}`
          : isAr
            ? `تم تسجيل الدفعة بنجاح بمبلغ ${money(totalAllocated)} (${methodConfig?.labelAr})`
            : `Payment of ${money(totalAllocated)} recorded (${methodConfig?.labelEn})`
      );

      invalidateInvoiceQueries();
      onPaymentSuccess?.();
      onOpenChange(false);
    } catch (err: any) {
      console.error("Failed to record payment:", err);
      const kind = err instanceof InvoiceSubmitError ? err.kind : "unknown";
      let baseMsg: string;
      if (kind === "unknown") {
        setOutcome("unknown");
        baseMsg = unknownOutcomeMessage(isAr);
      } else {
        pendingPayments.clear(invoice.id);
        setOutcome(kind === "conflict" ? "conflict" : null);
        const n = err.legIndex + 1;
        baseMsg =
          kind === "conflict"
            ? isAr
              ? `الدفعة ${n} سُجّلت سابقاً بمبلغ أو طريقة مختلفة. أغلق النافذة وراجع دفعات الفاتورة قبل المتابعة.`
              : `Payment ${n} was already recorded with a different amount or method. Close this dialog and check the invoice payments before continuing.`
            : err.message ||
              (isAr
                ? "فشل تسجيل الدفعة. يرجى المحاولة مرة أخرى."
                : "Couldn't record the payment. Please try again.");
      }
      invalidateInvoiceQueries();
      // Say how much is already on the ledger, so the cashier does not collect
      // those legs from the client a second time.
      const msg =
        isSplit && recorded.length > 0
          ? isAr
            ? `${baseMsg} (سُجّلت ${recorded.length} من ${legs.length} دفعات، وإعادة المحاولة ترسل الباقي فقط.)`
            : `${baseMsg} (${recorded.length} of ${legs.length} payments were recorded; retrying sends only the rest.)`
          : baseMsg;
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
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

        <fieldset disabled={isSubmitting || outcome !== null} className="min-w-0 space-y-4 py-2">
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
                aria-pressed={!isSplit}
                disabled={recordedLegIds.length > 0}
                size="sm"
                className="h-7 text-xs"
                onClick={() => setIsSplit(false)}
              >
                {isAr ? "دفعة واحدة" : "Single payment"}
              </Button>
              <Button
                type="button"
                variant={isSplit ? "default" : "outline"}
                aria-pressed={isSplit}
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
                <span
                  id="billing-payment-method-label"
                  className="text-xs font-medium text-foreground block mb-2"
                >
                  {isAr ? "وسيلة الدفع" : "Payment method"}
                </span>
                <div
                  role="group"
                  aria-labelledby="billing-payment-method-label"
                  className="grid grid-cols-2 gap-2 sm:grid-cols-3"
                >
                  {PAYMENT_METHODS_CONFIG.map((method) => {
                    const Icon = method.icon;
                    const isSelected = singleMethod === method.id;
                    return (
                      <button
                        key={method.id}
                        type="button"
                        aria-pressed={isSelected}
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
                    aria-describedby={singleRefMissing ? "billing-payment-ref-hint" : undefined}
                    className="text-xs font-mono"
                  />
                  {singleRefMissing && (
                    <p id="billing-payment-ref-hint" className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                      {isAr
                        ? "يُنصح بإدخال رقم العملية لمطابقة الدفعة مع جهاز الشبكة أو كشف البنك."
                        : "Add the receipt number so this payment can be matched to the terminal or bank statement."}
                    </p>
                  )}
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
                {legs.map((leg, idx) => {
                  const isRecorded = recordedLegIds.includes(leg.id);
                  return (
                  <div
                    key={leg.id}
                    className={`flex flex-col sm:flex-row items-center gap-2 rounded-lg border p-2 text-xs ${
                      isRecorded
                        ? "border-emerald-300 bg-emerald-50/60 dark:border-emerald-900 dark:bg-emerald-950/30"
                        : "border-border/80 bg-muted/20"
                    }`}
                  >
                    <div className="w-full sm:w-1/3">
                      <select
                        disabled={isRecorded}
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
                        disabled={isRecorded}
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
                        disabled={isRecorded}
                        value={leg.transactionRef}
                        onChange={(e) =>
                          handleUpdateLeg(leg.id, "transactionRef", e.target.value)
                        }
                        placeholder={isAr ? "المرجع / إيصال" : "Reference / receipt"}
                        aria-label={isAr ? `مرجع الدفعة ${idx + 1}` : `Payment ${idx + 1} reference`}
                        className="h-8 text-xs font-mono"
                      />
                    </div>

                    {isRecorded ? (
                      <span className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {isAr ? "سُجّلت" : "Recorded"}
                      </span>
                    ) : legs.length > 1 ? (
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
                    ) : null}
                  </div>
                  );
                })}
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
        </fieldset>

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
            disabled={isSubmitting || outcome === "conflict" || (!isValid && outcome !== "unknown")}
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
                {outcome === "unknown" ? (isAr ? "إعادة المحاولة" : "Retry") : isAr ? "تأكيد تسجيل الدفعة" : "Record payment"} ({money(totalAllocated)})
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

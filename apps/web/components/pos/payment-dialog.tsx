"use client";

import React, { useState, useMemo } from "react";
import {
  CreditCard,
  Banknote,
  Building,
  Layers,
  Terminal,
  CheckCircle2,
  AlertCircle,
  Plus,
  Trash2,
  Receipt,
  ArrowRight,
  ShieldCheck,
  Loader2,
} from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

export type PaymentMethodType =
  | "cash"
  | "card_manual"
  | "bank_transfer"
  | "external_terminal"
  | "split";

export interface PaymentRecord {
  method: string;
  amount: number; // in SAR
  amountHalalas: number; // in Halalas
  reference?: string;
  terminalId?: string;
  authCode?: string;
  cardScheme?: string;
  bankName?: string;
}

export interface CheckoutPaymentPayload {
  paymentMethod: PaymentMethodType;
  payments: PaymentRecord[];
  totalAmountSar: number;
  totalAmountHalalas: number;
  cashReceivedSar?: number;
  changeDueSar?: number;
  idempotencyKey: string;
}

export interface PaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  totalAmount: number; // in SAR
  onConfirmPayment: (payload: CheckoutPaymentPayload) => Promise<void>;
  customerName?: string;
  isSubmitting?: boolean;
  sessionIdempotencyKey?: string;
}

// `en` doubles as the stored bankName so recorded payments stay stable across locales.
const SAUDI_BANKS: ReadonlyArray<{ en: string; ar: string }> = [
  { en: "Al Rajhi Bank", ar: "مصرف الراجحي" },
  { en: "Saudi National Bank (SNB)", ar: "البنك الأهلي السعودي" },
  { en: "Alinma Bank", ar: "مصرف الإنماء" },
  { en: "Riyad Bank", ar: "بنك الرياض" },
  { en: "Bank Albilad", ar: "بنك البلاد" },
  { en: "Arab National Bank (ANB)", ar: "البنك العربي الوطني" },
  { en: "Bank AlJazira", ar: "بنك الجزيرة" },
  { en: "Saudi Awwal Bank (SAB)", ar: "البنك السعودي الأول" },
];

export function PaymentDialog({
  open,
  onOpenChange,
  totalAmount,
  onConfirmPayment,
  customerName,
  isSubmitting = false,
  sessionIdempotencyKey,
}: PaymentDialogProps) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const sar = isAr ? "ر.س" : "SAR";
  const displayCustomerName = customerName || (isAr ? "عميل نقدي عابر" : "Walk-in customer");
  const [activeTab, setActiveTab] = useState<PaymentMethodType>("cash");

  // Cash state
  const [cashTendered, setCashTendered] = useState<string>(String(totalAmount));

  // Manual Card state
  const [cardScheme, setCardScheme] = useState<string>("mada");
  const [cardRef, setCardRef] = useState<string>("");

  // Bank Transfer state
  const [selectedBank, setSelectedBank] = useState<string>(SAUDI_BANKS[0].en);
  const [transferRef, setTransferRef] = useState<string>("");

  // External POS Terminal state («مدفوع عبر جهاز خارجي»)
  const [extTerminalId, setExtTerminalId] = useState<string>("POS-TID-01");
  const [extRrn, setExtRrn] = useState<string>("");
  const [extAuthCode, setExtAuthCode] = useState<string>("");
  const [extCardScheme, setExtCardScheme] = useState<string>("mada");

  // Split payments state
  const [splitLines, setSplitLines] = useState<
    { id: string; method: "cash" | "card" | "transfer"; amount: number; ref?: string }[]
  >([
    { id: "1", method: "cash", amount: Math.floor(totalAmount / 2) },
    { id: "2", method: "card", amount: Math.ceil(totalAmount / 2) },
  ]);

  // Reset tender when totalAmount changes or dialog opens
  React.useEffect(() => {
    if (open) {
      setCashTendered(String(totalAmount));
      setSplitLines([
        { id: "1", method: "cash", amount: Math.round((totalAmount / 2) * 100) / 100 },
        {
          id: "2",
          method: "card",
          amount: Math.round((totalAmount - (totalAmount / 2)) * 100) / 100,
        },
      ]);
    }
  }, [open, totalAmount]);

  // Cash Change calculations
  const parsedCash = parseFloat(cashTendered) || 0;
  const cashChange = Math.max(0, parsedCash - totalAmount);
  const cashRemaining = Math.max(0, totalAmount - parsedCash);

  // Split calculations
  // Compare in halalas: a float tolerance of 0.01 SAR let a split fall one halala short.
  const totalHalalas = Math.round(totalAmount * 100);
  const splitTotalHalalas = splitLines.reduce(
    (acc, curr) => acc + Math.round((curr.amount || 0) * 100),
    0
  );
  const splitRemaining = (totalHalalas - splitTotalHalalas) / 100;
  const splitHasInvalidLine = splitLines.some((l) => !(l.amount > 0));
  const splitBalanced = splitTotalHalalas === totalHalalas && !splitHasInvalidLine;

  const handleQuickCash = (added: number) => {
    const current = parseFloat(cashTendered) || 0;
    setCashTendered((current + added).toFixed(2));
  };

  const handleExactCash = () => {
    setCashTendered(totalAmount.toFixed(2));
  };

  const handleConfirm = async () => {
    const idempotencyKey =
      sessionIdempotencyKey ||
      `pos_pay_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const totalAmountHalalas = Math.round(totalAmount * 100);

    let payments: PaymentRecord[] = [];

    if (activeTab === "cash") {
      if (parsedCash < totalAmount) {
        return; // cannot proceed with incomplete cash payment
      }
      payments = [
        {
          method: "cash",
          amount: totalAmount,
          amountHalalas: totalAmountHalalas,
          reference: `نقد مستلم: ${parsedCash.toFixed(2)} ر.س | الباقي: ${cashChange.toFixed(2)} ر.س`,
        },
      ];
    } else if (activeTab === "card_manual") {
      payments = [
        {
          method: "card_manual",
          amount: totalAmount,
          amountHalalas: totalAmountHalalas,
          cardScheme,
          reference: cardRef.trim() || `بطاقة ${cardScheme}`,
        },
      ];
    } else if (activeTab === "bank_transfer") {
      payments = [
        {
          method: "bank_transfer",
          amount: totalAmount,
          amountHalalas: totalAmountHalalas,
          bankName: selectedBank,
          reference: transferRef.trim() || `تحويل إلى ${selectedBank}`,
        },
      ];
    } else if (activeTab === "external_terminal") {
      payments = [
        {
          method: "external_terminal",
          amount: totalAmount,
          amountHalalas: totalAmountHalalas,
          terminalId: extTerminalId,
          reference: extRrn.trim() || "مدفوع عبر جهاز خارجي",
          authCode: extAuthCode.trim() || undefined,
          cardScheme: extCardScheme,
        },
      ];
    } else if (activeTab === "split") {
      if (!splitBalanced) {
        return; // split lines must be positive and add up to the grand total exactly
      }
      payments = splitLines.map((l) => ({
        method: l.method === "cash" ? "cash" : l.method === "card" ? "card_manual" : "bank_transfer",
        amount: l.amount,
        amountHalalas: Math.round(l.amount * 100),
        reference: l.ref || `دفع مقسم (${l.method})`,
      }));
    }

    await onConfirmPayment({
      paymentMethod: activeTab,
      payments,
      totalAmountSar: totalAmount,
      totalAmountHalalas,
      cashReceivedSar: activeTab === "cash" ? parsedCash : undefined,
      changeDueSar: activeTab === "cash" ? cashChange : undefined,
      idempotencyKey,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl max-h-[95vh] overflow-y-auto" dir={dir}>
        <DialogHeader>
          <DialogTitle className="text-base font-bold flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Receipt className="h-5 w-5 text-emerald-600" />
              <span>{isAr ? "تحصيل الفاتورة والدفع" : "Collect payment"}</span>
            </div>
            <Badge variant="outline" className="text-xs font-mono font-normal">
              {displayCustomerName}
            </Badge>
          </DialogTitle>
        </DialogHeader>

        {/* Top Total Banner */}
        <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between">
          <div>
            <div className="text-xs text-emerald-800 dark:text-emerald-300 font-medium">
              {isAr ? "المبلغ الإجمالي المستحق (شامل 15% ضريبة):" : "Total due (incl. 15% VAT):"}
            </div>
            <div className="text-3xl font-extrabold tabular-data text-emerald-700 dark:text-emerald-300 mt-1">
              {totalAmount.toFixed(2)}{" "}
              <span className="text-sm font-normal text-muted-foreground">{sar}</span>
            </div>
          </div>
          <div className="text-end">
            <Badge className="bg-emerald-600 text-white font-mono text-xs py-1 px-2.5">
              ZATCA Fatoorah Phase 1
            </Badge>
          </div>
        </div>

        {/* Payment Methods Tabs */}
        <Tabs
          value={activeTab}
          onValueChange={(val) => setActiveTab(val as PaymentMethodType)}
          className="w-full mt-1"
        >
          <TabsList className="grid grid-cols-5 h-11 bg-muted p-1">
            <TabsTrigger value="cash" className="text-xs font-semibold flex items-center gap-1">
              <Banknote className="h-3.5 w-3.5" />
              {isAr ? "نقداً" : "Cash"}
            </TabsTrigger>
            <TabsTrigger value="card_manual" className="text-xs font-semibold flex items-center gap-1">
              <CreditCard className="h-3.5 w-3.5" />
              {isAr ? "بطاقة" : "Card"}
            </TabsTrigger>
            <TabsTrigger
              value="external_terminal"
              className="text-xs font-semibold flex items-center gap-1"
              title={isAr ? "تسجيل عملية تمت على جهاز الشبكة البنكي" : "Record a payment taken on a bank terminal"}
            >
              <Terminal className="h-3.5 w-3.5" />
              {isAr ? "جهاز خارجي" : "Terminal"}
            </TabsTrigger>
            <TabsTrigger value="bank_transfer" className="text-xs font-semibold flex items-center gap-1">
              <Building className="h-3.5 w-3.5" />
              {isAr ? "تحويل" : "Transfer"}
            </TabsTrigger>
            <TabsTrigger value="split" className="text-xs font-semibold flex items-center gap-1">
              <Layers className="h-3.5 w-3.5" />
              {isAr ? "مقسم" : "Split"}
            </TabsTrigger>
          </TabsList>

          {/* 1. CASH TAB */}
          <TabsContent value="cash" className="space-y-4 pt-3">
            <div>
              <label htmlFor="pos-cash-tendered" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "المبلغ المستلم من العميل (ر.س):" : "Cash received (SAR):"}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="pos-cash-tendered"
                  type="number"
                  min="0"
                  step="0.01"
                  value={cashTendered}
                  onChange={(e) => setCashTendered(e.target.value)}
                  className="h-12 text-center text-2xl font-bold font-mono focus-visible:ring-emerald-500"
                  autoFocus
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleExactCash}
                  className="h-12 px-3 text-xs font-bold shrink-0"
                >
                  {isAr ? "المبلغ بالضبط" : "Exact amount"}
                </Button>
              </div>
            </div>

            {/* Quick cash denomination buttons */}
            <div className="grid grid-cols-4 gap-1.5">
              {[5, 10, 20, 50, 100, 200, 500].map((denom) => (
                <Button
                  key={denom}
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => handleQuickCash(denom)}
                  className="min-h-[40px] text-xs font-bold font-mono"
                >
                  +{denom} {sar}
                </Button>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCashTendered(totalAmount.toFixed(2))}
                className="min-h-[40px] text-xs font-bold"
              >
                {isAr ? "المبلغ بالضبط" : "Exact amount"}
              </Button>
            </div>

            {/* Change Calculator (حاسبة الباقي النقدي) */}
            <div
              className={`p-3.5 rounded-xl border flex items-center justify-between transition-colors ${
                cashChange > 0
                  ? "bg-emerald-500/10 border-emerald-400 text-emerald-800 dark:text-emerald-300"
                  : cashRemaining > 0
                  ? "bg-destructive/10 border-destructive/40 text-destructive"
                  : "bg-muted/50 border-border text-foreground"
              }`}
            >
              <div className="flex items-center gap-2">
                {cashRemaining > 0 ? (
                  <AlertCircle className="h-5 w-5 text-destructive" />
                ) : (
                  <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                )}
                <div>
                  <div className="text-xs font-semibold">
                    {cashRemaining > 0
                      ? isAr
                        ? "المبلغ المتبقي للتحصيل:"
                        : "Still to collect:"
                      : isAr
                        ? "الباقي النقدي للعميل:"
                        : "Change due:"}
                  </div>
                  <div className="text-xl font-extrabold font-mono mt-0.5">
                    {cashRemaining > 0 ? cashRemaining.toFixed(2) : cashChange.toFixed(2)} {sar}
                  </div>
                </div>
              </div>
              <Badge
                variant="outline"
                className={`text-xs font-medium ${
                  cashChange >= 0 && cashRemaining === 0
                    ? "border-emerald-500 text-emerald-700 bg-emerald-50 dark:bg-emerald-950"
                    : "border-destructive text-destructive"
                }`}
              >
                {cashRemaining > 0 ? (isAr ? "غير مكتمل" : "Incomplete") : isAr ? "جاهز للتسليم" : "Ready"}
              </Badge>
            </div>
          </TabsContent>

          {/* 2. MANUAL CARD TAB */}
          <TabsContent value="card_manual" className="space-y-4 pt-3">
            <div>
              <label className="text-xs font-semibold text-foreground mb-1.5 block">
                {isAr ? "شبكة البطاقة:" : "Card network:"}
              </label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: "mada", label: isAr ? "مدى" : "mada" },
                  { id: "visa", label: "Visa / Mastercard" },
                  { id: "credit", label: isAr ? "بطاقة ائتمان أخرى" : "Other credit card" },
                ].map((s) => (
                  <Button
                    key={s.id}
                    type="button"
                    variant={cardScheme === s.id ? "default" : "outline"}
                    onClick={() => setCardScheme(s.id)}
                    className="h-10 text-xs font-bold"
                  >
                    {s.label}
                  </Button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="pos-card-ref" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "الرقم المرجعي للعملية أو آخر 4 أرقام (اختياري):" : "Transaction reference or last 4 digits (optional):"}
              </label>
              <Input
                id="pos-card-ref"
                type="text"
                value={cardRef}
                onChange={(e) => setCardRef(e.target.value)}
                placeholder={isAr ? "مثال: AUTH-8823 أو آخر 4 أرقام 4242" : "e.g. AUTH-8823 or last 4 digits 4242"}
                className="h-10 font-mono text-sm"
              />
            </div>

            <div className="p-3 rounded-lg bg-muted/40 border border-border text-xs text-muted-foreground">
              {isAr
                ? "يتم تسجيل العملية كدفع إلكتروني مباشر وتضمين مرجع العملية في الإيصال الضريبي."
                : "Recorded as a direct electronic payment; the reference is printed on the tax receipt."}
            </div>
          </TabsContent>

          {/* 3. EXTERNAL DEVICE MANUAL RECORD MODE («مدفوع عبر جهاز خارجي») */}
          <TabsContent value="external_terminal" className="space-y-3 pt-3">
            <div className="p-3 rounded-lg border border-sky-300 bg-sky-50 dark:bg-sky-950/40 text-xs text-sky-900 dark:text-sky-200 flex items-start gap-2">
              <Terminal className="h-4 w-4 mt-0.5 text-sky-600 shrink-0" />
              <div>
                <span className="font-bold">{isAr ? "وضع تسجيل جهاز نقاط البيع الخارجي:" : "External POS terminal mode:"}</span>
                <p className="mt-0.5 text-[11px] text-sky-800 dark:text-sky-300">
                  {isAr
                    ? "استخدم هذا الوضع عند قيام العميل بالدفع عبر جهاز شبكة بنكي منفصل لتسجيل رمز الموافقة ورقم المرجع (RRN) لضمان دقة المطابقة البنكية للوردية."
                    : "Use this when the client pays on a separate bank terminal. Record the approval code and RRN so the shift reconciles with the bank."}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="pos-ext-rrn" className="text-xs font-semibold text-foreground mb-1 block">
                  {isAr ? "رقم المرجع المصرفي (RRN):" : "Bank reference (RRN):"}
                </label>
                <Input
                  id="pos-ext-rrn"
                  type="text"
                  value={extRrn}
                  onChange={(e) => setExtRrn(e.target.value)}
                  placeholder={isAr ? "مثال: 94827103948" : "e.g. 94827103948"}
                  className="h-9 font-mono text-xs"
                />
              </div>

              <div>
                <label htmlFor="pos-ext-auth" className="text-xs font-semibold text-foreground mb-1 block">
                  {isAr ? "رمز الموافقة:" : "Approval code:"}
                </label>
                <Input
                  id="pos-ext-auth"
                  type="text"
                  value={extAuthCode}
                  onChange={(e) => setExtAuthCode(e.target.value)}
                  placeholder={isAr ? "مثال: 049281" : "e.g. 049281"}
                  className="h-9 font-mono text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="pos-ext-tid" className="text-xs font-semibold text-foreground mb-1 block">
                  {isAr ? "معرف جهاز نقطة البيع (TID):" : "Terminal ID (TID):"}
                </label>
                <Input
                  id="pos-ext-tid"
                  type="text"
                  value={extTerminalId}
                  onChange={(e) => setExtTerminalId(e.target.value)}
                  placeholder="TID-1002"
                  className="h-9 font-mono text-xs"
                />
              </div>

              <div>
                <label htmlFor="pos-ext-scheme" className="text-xs font-semibold text-foreground mb-1 block">
                  {isAr ? "نوع البطاقة:" : "Card type:"}
                </label>
                <select
                  id="pos-ext-scheme"
                  value={extCardScheme}
                  onChange={(e) => setExtCardScheme(e.target.value)}
                  className="w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
                >
                  <option value="mada">{isAr ? "مدى" : "mada"}</option>
                  <option value="visa">{isAr ? "فيزا" : "Visa"}</option>
                  <option value="mastercard">{isAr ? "ماستركارد" : "Mastercard"}</option>
                  <option value="gccnet">{isAr ? "شبكة الخليج" : "GCC Net"}</option>
                </select>
              </div>
            </div>
          </TabsContent>

          {/* 4. BANK TRANSFER TAB */}
          <TabsContent value="bank_transfer" className="space-y-3 pt-3">
            <div>
              <label htmlFor="pos-transfer-bank" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "الحساب البنكي المحول إليه:" : "Receiving bank account:"}
              </label>
              <select
                id="pos-transfer-bank"
                value={selectedBank}
                onChange={(e) => setSelectedBank(e.target.value)}
                className="w-full h-10 rounded-md border border-input bg-background px-3 text-xs font-medium"
              >
                {SAUDI_BANKS.map((b) => (
                  <option key={b.en} value={b.en}>
                    {isAr ? b.ar : b.en}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pos-transfer-ref" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "رقم الحوالة أو اسم المحول:" : "Transfer number or sender name:"}
              </label>
              <Input
                id="pos-transfer-ref"
                type="text"
                value={transferRef}
                onChange={(e) => setTransferRef(e.target.value)}
                placeholder={isAr ? "مثال: تحويل سريع - إبراهيم الخالدي" : "e.g. instant transfer - sender name"}
                className="h-10 text-xs"
              />
            </div>
          </TabsContent>

          {/* 5. SPLIT PAYMENTS TAB */}
          <TabsContent value="split" className="space-y-3 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">{isAr ? "دفعات مجزأة:" : "Split payments:"}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setSplitLines((prev) => [
                    ...prev,
                    {
                      id: String(Date.now()),
                      method: "card",
                      amount: Math.max(0, splitRemaining),
                    },
                  ])
                }
                className="h-7 text-xs"
              >
                <Plus className="h-3 w-3 me-1" />
                {isAr ? "إضافة دفعة" : "Add payment"}
              </Button>
            </div>

            <div className="space-y-2 max-h-48 overflow-y-auto">
              {splitLines.map((line, idx) => (
                <div
                  key={line.id}
                  className="flex items-center gap-2 p-2 rounded-lg border bg-muted/20"
                >
                  <select
                    value={line.method}
                    onChange={(e) => {
                      const val = e.target.value as any;
                      setSplitLines((prev) =>
                        prev.map((item) =>
                          item.id === line.id ? { ...item, method: val } : item
                        )
                      );
                    }}
                    aria-label={isAr ? `طريقة الدفعة ${idx + 1}` : `Payment ${idx + 1} method`}
                    className="h-8 rounded border border-input bg-background px-2 text-xs"
                  >
                    <option value="cash">{isAr ? "نقداً" : "Cash"}</option>
                    <option value="card">{isAr ? "بطاقة مدى" : "mada card"}</option>
                    <option value="transfer">{isAr ? "تحويل بنكي" : "Bank transfer"}</option>
                  </select>

                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    aria-label={isAr ? `مبلغ الدفعة ${idx + 1} (ر.س)` : `Payment ${idx + 1} amount (SAR)`}
                    aria-invalid={!(line.amount > 0)}
                    value={line.amount}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      setSplitLines((prev) =>
                        prev.map((item) =>
                          item.id === line.id ? { ...item, amount: val } : item
                        )
                      );
                    }}
                    className="h-8 text-center font-bold font-mono text-xs flex-1"
                  />

                  {splitLines.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() =>
                        setSplitLines((prev) => prev.filter((i) => i.id !== line.id))
                      }
                      className="h-7 w-7 text-destructive"
                      aria-label={isAr ? `حذف الدفعة ${idx + 1}` : `Remove payment ${idx + 1}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex justify-between items-center text-xs pt-2 border-t border-border">
              <span>
                {splitHasInvalidLine
                  ? isAr
                    ? "كل دفعة يجب أن تكون أكبر من صفر"
                    : "Each payment must be more than zero"
                  : isAr
                    ? "المتبقي للتسوية:"
                    : "Remaining to allocate:"}
              </span>
              <span
                className={`font-mono font-bold ${
                  splitBalanced ? "text-emerald-600" : "text-destructive"
                }`}
              >
                {splitRemaining.toFixed(2)} {sar}
              </span>
            </div>
          </TabsContent>
        </Tabs>

        <DialogFooter className="mt-4 gap-2 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
            className="text-xs"
          >
            {isAr ? "إلغاء [Esc]" : "Cancel [Esc]"}
          </Button>

          <Button
            type="button"
            onClick={handleConfirm}
            disabled={
              isSubmitting ||
              (activeTab === "cash" && parsedCash < totalAmount) ||
              (activeTab === "split" && !splitBalanced)
            }
            className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-6 h-10 flex items-center gap-1.5"
          >
            {isSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ShieldCheck className="h-4 w-4" />
            )}
            <span>
              {isSubmitting
                ? isAr
                  ? "جاري إصدار الفاتورة..."
                  : "Issuing invoice..."
                : isAr
                  ? "تأكيد الدفع وطباعة الفاتورة"
                  : "Confirm payment & print"}
            </span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

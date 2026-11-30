"use client";

import React, { useState, useMemo, useEffect } from "react";
import {
  Clock,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  DollarSign,
  Banknote,
  Receipt,
  FileSpreadsheet,
  Calculator,
  Lock,
  Unlock,
  Loader2,
} from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { formatNumber, useTranslation } from "@/lib/i18n";

export interface PosShiftData {
  id: string;
  registerId: string;
  registerName?: string;
  cashierName?: string;
  status: "open" | "closed";
  openedAt: Date | string;
  closedAt?: Date | string | null;
  openingFloatHalalas: number;
  expectedCashHalalas?: number;
  actualCashHalalas?: number;
  cashDifferenceHalalas?: number;
  differenceReason?: string | null;
  supervisorNotes?: string | null;
  // Financial breakdown
  totalCashSalesHalalas?: number;
  totalCardSalesHalalas?: number;
  totalTransferSalesHalalas?: number;
  totalRefundsHalalas?: number;
  transactionCount?: number;
}

export interface ShiftDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentShift: PosShiftData | null;
  onOpenShift: (params: {
    registerId: string;
    openingFloatHalalas: number;
    notes?: string;
  }) => Promise<void>;
  onCloseShift: (params: {
    shiftId: string;
    actualCashHalalas: number;
    differenceReason?: string;
    supervisorNotes?: string;
  }) => Promise<void>;
  registers?: { id: string; name: string; code: string }[];
  cashierName?: string;
  isSubmitting?: boolean;
}

const DEFAULT_REGISTERS = [
  { id: "a971434d-b80a-42f5-aee3-e4fe4cba74e9", name: "نقطة بيع الصيدلية الرئيسية", code: "REG-01" },
  { id: "00a00000-0000-0000-0000-000000000001", name: "كاشير الاستقبال والعيادات", code: "REG-MAIN-01" },
  { id: "00a00000-0000-0000-0000-000000000002", name: "نقطة مستودع الأعلاف والمستلزمات", code: "REG-03" },
];

export function ShiftDialog({
  open,
  onOpenChange,
  currentShift,
  onOpenShift,
  onCloseShift,
  registers = DEFAULT_REGISTERS,
  cashierName,
  isSubmitting = false,
}: ShiftDialogProps) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const resolvedCashierName = cashierName || (isAr ? "الكاشير المناوب" : "Duty Cashier");
  const sar = isAr ? "ر.س" : "SAR";
  // Shift totals run into thousands: show them grouped, always with 2 decimals.
  const money = (sarValue: number) =>
    formatNumber(sarValue, locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const isShiftOpen = Boolean(currentShift && currentShift.status === "open");

  // Open Shift Form State
  const [selectedRegisterId, setSelectedRegisterId] = useState<string>(
    registers[0]?.id || "a971434d-b80a-42f5-aee3-e4fe4cba74e9"
  );

  useEffect(() => {
    if (registers && registers.length > 0) {
      if (!selectedRegisterId || selectedRegisterId.startsWith("reg-")) {
        setSelectedRegisterId(registers[0].id);
      }
    }
  }, [registers, selectedRegisterId]);
  const [openingFloatSar, setOpeningFloatSar] = useState<string>("500.00");
  const [openNotes, setOpenNotes] = useState<string>("");

  // Close Shift Form State
  const [actualCashSar, setActualCashSar] = useState<string>("");
  const [differenceReason, setDifferenceReason] = useState<string>("");
  const [supervisorNotes, setSupervisorNotes] = useState<string>("");
  const [showDenomHelper, setShowDenomHelper] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Denominations counter
  const [denoms, setDenoms] = useState<{ [denom: number]: number }>({
    500: 0,
    200: 0,
    100: 0,
    50: 0,
    20: 0,
    10: 0,
    5: 0,
    1: 0,
  });

  const countedDenomTotal = useMemo(() => {
    return Object.entries(denoms).reduce((sum, [denom, count]) => {
      return sum + Number(denom) * (count || 0);
    }, 0);
  }, [denoms]);

  const applyDenomTotal = () => {
    setActualCashSar(countedDenomTotal.toFixed(2));
    setShowDenomHelper(false);
  };

  // Expected cash calculation
  const openingFloatSarVal = currentShift
    ? currentShift.openingFloatHalalas / 100
    : 0;
  const cashSalesSarVal = currentShift
    ? (currentShift.totalCashSalesHalalas ?? 0) / 100
    : 0;
  const refundsSarVal = currentShift
    ? (currentShift.totalRefundsHalalas ?? 0) / 100
    : 0;
  // Prefer the server's reconciled figure so the drawer is checked against the
  // same expected cash the Z-Report records.
  const expectedCashSar =
    currentShift?.expectedCashHalalas != null
      ? currentShift.expectedCashHalalas / 100
      : Math.max(0, openingFloatSarVal + cashSalesSarVal - refundsSarVal);

  // Variance calculation (in halalas, so a one-halala difference still needs a reason)
  const parsedActualCash = parseFloat(actualCashSar);
  const hasEnteredActual = !isNaN(parsedActualCash);
  const varianceHalalas = hasEnteredActual
    ? Math.round(parsedActualCash * 100) - Math.round(expectedCashSar * 100)
    : 0;
  const varianceSar = varianceHalalas / 100;
  const hasVariance = hasEnteredActual && varianceHalalas !== 0;

  // Reset the forms each time the dialog opens (or the shift changes) — not on
  // every refetch of the live totals, which used to overwrite the cash the
  // cashier was typing. The counted field starts empty: pre-filling the expected
  // figure let a shift be closed as "balanced" in one click, without counting.
  const shiftId = currentShift?.id ?? null;
  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    setActualCashSar("");
    setDifferenceReason("");
    setSupervisorNotes("");
    setShowDenomHelper(false);
    setDenoms({ 500: 0, 200: 0, 100: 0, 50: 0, 20: 0, 10: 0, 5: 0, 1: 0 });
    setOpenNotes("");
  }, [open, shiftId]);

  const handleOpenSubmit = async () => {
    setValidationError(null);
    const floatNum = parseFloat(openingFloatSar);
    if (isNaN(floatNum) || floatNum < 0) {
      setValidationError(isAr ? "يرجى إدخال عهدة نقدية افتتاحية صحيحة" : "Enter a valid opening cash float");
      return;
    }
    const floatHalalas = Math.round(floatNum * 100);
    await onOpenShift({
      registerId: selectedRegisterId,
      openingFloatHalalas: floatHalalas,
      notes: openNotes.trim() || undefined,
    });
  };

  const handleCloseSubmit = async () => {
    setValidationError(null);
    if (!currentShift) return;

    if (!hasEnteredActual || parsedActualCash < 0) {
      setValidationError(isAr ? "يرجى إدخال النقد الفعلي المعدود في الصندوق" : "Enter the cash counted in the drawer");
      return;
    }

    if (hasVariance && !differenceReason.trim()) {
      setValidationError(
        isAr
          ? "يوجد فارق في الصندوق (عجز أو زيادة). يجب تحديد سبب الفارق."
          : "The drawer is over or short. Give a reason for the difference."
      );
      return;
    }

    const actualHalalas = Math.round(parsedActualCash * 100);
    await onCloseShift({
      shiftId: currentShift.id,
      actualCashHalalas: actualHalalas,
      differenceReason: differenceReason.trim() || undefined,
      supervisorNotes: supervisorNotes.trim() || undefined,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[95vh] overflow-y-auto" dir={dir}>
        <DialogHeader>
          <DialogTitle className="text-base font-bold flex items-center gap-2">
            <Clock className="h-5 w-5 text-primary" />
            <span>
              {isShiftOpen
                ? isAr
                  ? "إغلاق الوردية ومطابقة الصندوق (Z-Report)"
                  : "Close Shift & Cash Reconciliation (Z-Report)"
                : isAr
                ? "فتح وردية بيع جديدة"
                : "Open New Sales Shift"}
            </span>
          </DialogTitle>
        </DialogHeader>

        {!isShiftOpen ? (
          /* ================= MODE 1: OPEN SHIFT ================= */
          <div className="space-y-4 py-2">
            <div className="p-3.5 rounded-xl bg-muted/40 border border-border flex items-center justify-between">
              <div>
                <div className="text-xs text-muted-foreground">
                  {isAr ? "الكاشير المسؤول:" : "Assigned Cashier:"}
                </div>
                <div className="text-sm font-bold text-foreground mt-0.5">
                  {resolvedCashierName}
                </div>
              </div>
              <Badge variant="success" className="text-xs">
                {isAr ? "جاهز لفتح الصندوق" : "Ready to Open"}
              </Badge>
            </div>

            <div>
              <label htmlFor="shift-register" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "اختر نقطة البيع / الكاشير:" : "Select POS Register:"}
              </label>
              <select
                id="shift-register"
                value={selectedRegisterId}
                onChange={(e) => setSelectedRegisterId(e.target.value)}
                className="w-full h-10 rounded-md border border-input bg-background px-3 text-xs font-medium"
              >
                {registers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.code})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="shift-opening-float" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "العهدة النقدية الافتتاحية (ر.س):" : "Opening cash float (SAR):"}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="shift-opening-float"
                  type="number"
                  min="0"
                  step="0.01"
                  value={openingFloatSar}
                  onChange={(e) => setOpeningFloatSar(e.target.value)}
                  className="h-11 font-mono text-xl font-bold text-center"
                  placeholder="0.00"
                  autoFocus
                />
                <div className="flex gap-1">
                  {[200, 300, 500, 1000].map((v) => (
                    <Button
                      key={v}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setOpeningFloatSar(v.toFixed(2))}
                      className="h-11 text-xs px-2 font-mono"
                    >
                      {v}
                    </Button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                {isAr
                  ? "المبلغ النقدي المسلم للكاشير في بداية الدوام كصرافة (الفكة)."
                  : "Cash handed to the cashier at the start of the shift for change."}
              </p>
            </div>

            <div>
              <label htmlFor="shift-open-notes" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "ملاحظات الفتح (اختياري):" : "Opening notes (optional):"}
              </label>
              <Input
                id="shift-open-notes"
                type="text"
                value={openNotes}
                onChange={(e) => setOpenNotes(e.target.value)}
                placeholder={isAr ? "مثال: استلام وردية صباحية" : "e.g. morning shift handover"}
                className="h-9 text-xs"
              />
            </div>

            {validationError && (
              <div className="text-xs text-destructive flex items-center gap-1 font-medium">
                <AlertTriangle className="h-4 w-4" />
                {validationError}
              </div>
            )}

            <DialogFooter className="mt-4 gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isSubmitting}
                className="text-xs"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="button"
                onClick={handleOpenSubmit}
                disabled={isSubmitting}
                className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-6 h-10 flex items-center gap-1.5"
              >
                {isSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Unlock className="h-4 w-4" />
                )}
                <span>
                  {isSubmitting
                    ? isAr
                      ? "جاري الفتح..."
                      : "Opening..."
                    : isAr
                      ? "تأكيد وفتح الوردية"
                      : "Confirm & open shift"}
                </span>
              </Button>
            </DialogFooter>
          </div>
        ) : (
          /* ================= MODE 2: CLOSE SHIFT ================= */
          <div className="space-y-4 py-2">
            {/* Shift Financial Summary */}
            <div className="rounded-xl border border-border bg-card p-3.5 space-y-2 text-xs">
              <div className="flex justify-between items-center pb-2 border-b border-border">
                <span className="font-semibold text-muted-foreground">{isAr ? "نقطة البيع:" : "Register:"}</span>
                <span className="font-bold text-foreground">
                  {currentShift?.registerName || (isAr ? "نقطة البيع الرئيسية" : "Main register")}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                <div className="p-2 rounded-lg bg-muted/30">
                  <span className="text-muted-foreground block text-[11px]">{isAr ? "العهدة الافتتاحية:" : "Opening float:"}</span>
                  <span className="font-mono font-bold text-foreground text-sm">
                    {money(openingFloatSarVal)} {sar}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-emerald-50/50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                  <span className="text-emerald-800 dark:text-emerald-300 block text-[11px]">{isAr ? "مبيعات نقدية:" : "Cash sales:"}</span>
                  <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300 text-sm">
                    {money(cashSalesSarVal)} {sar}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-sky-50/50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800">
                  <span className="text-sky-800 dark:text-sky-300 block text-[11px]">{isAr ? "مبيعات بطاقة ومدى:" : "Card & mada sales:"}</span>
                  <span className="font-mono font-bold text-sky-700 dark:text-sky-300 text-sm">
                    {money((currentShift?.totalCardSalesHalalas ?? 0) / 100)} {sar}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-purple-50/50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800">
                  <span className="text-purple-800 dark:text-purple-300 block text-[11px]">{isAr ? "تحويلات بنكية:" : "Bank transfers:"}</span>
                  <span className="font-mono font-bold text-purple-700 dark:text-purple-300 text-sm">
                    {money((currentShift?.totalTransferSalesHalalas ?? 0) / 100)} {sar}
                  </span>
                </div>
              </div>

              {refundsSarVal > 0 && (
                <div className="flex justify-between text-red-600 font-medium pt-1">
                  <span>{isAr ? "مرتجعات نقدية منصرفة:" : "Cash refunds paid out:"}</span>
                  <span className="font-mono">-{money(refundsSarVal)} {sar}</span>
                </div>
              )}

              {/* Expected cash highlight */}
              <div className="flex justify-between items-baseline pt-2 border-t border-border font-bold">
                <span className="text-foreground">{isAr ? "النقد المتوقع في الدرج:" : "Expected cash in drawer:"}</span>
                <span className="text-lg font-mono text-emerald-600 dark:text-emerald-400">
                  {money(expectedCashSar)} {sar}
                </span>
              </div>
            </div>

            {/* Actual Counted Cash Input */}
            <div>
              <div className="flex justify-between items-center mb-1">
                <label htmlFor="shift-actual-cash" className="text-xs font-semibold text-foreground">
                  {isAr ? "النقد الفعلي المعدود في الصندوق (ر.س):" : "Cash counted in drawer (SAR):"}
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowDenomHelper(!showDenomHelper)}
                  className="h-6 text-[11px] text-emerald-600 hover:text-emerald-700"
                >
                  <Calculator className="h-3 w-3 me-1" />
                  {showDenomHelper
                    ? isAr
                      ? "إخفاء عداد الفئات"
                      : "Hide denomination counter"
                    : isAr
                      ? "حاسبة فئات النقد"
                      : "Denomination counter"}
                </Button>
              </div>

              <Input
                id="shift-actual-cash"
                type="number"
                min="0"
                step="0.01"
                value={actualCashSar}
                onChange={(e) => setActualCashSar(e.target.value)}
                placeholder="0.00"
                className="h-11 font-mono text-xl font-bold text-center"
                autoFocus
              />
            </div>

            {/* Denomination Counter Accordion */}
            {showDenomHelper && (
              <div className="p-3 rounded-lg border border-border bg-muted/30 space-y-2 animate-in fade-in">
                <div className="text-[11px] font-bold text-muted-foreground">
                  {isAr ? "أدخل عدد الأوراق لكل فئة:" : "Enter the count for each denomination:"}
                </div>
                <div className="grid grid-cols-4 gap-2 text-xs">
                  {[500, 200, 100, 50, 20, 10, 5, 1].map((denom) => (
                    <div key={denom} className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground block text-center font-mono">
                        {denom} {sar}
                      </span>
                      <Input
                        type="number"
                        min="0"
                        step="1"
                        aria-label={isAr ? `عدد فئة ${denom} ر.س` : `Count of ${denom} SAR`}
                        value={denoms[denom] || ""}
                        onChange={(e) =>
                          setDenoms({
                            ...denoms,
                            [denom]: Math.max(0, parseInt(e.target.value, 10) || 0),
                          })
                        }
                        className="h-7 text-center font-mono text-xs px-1"
                      />
                    </div>
                  ))}
                </div>
                <div className="flex justify-between items-center pt-2 border-t border-border">
                  <span className="text-xs font-semibold">{isAr ? "المجموع المحسوب:" : "Counted total:"}</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-xs">{money(countedDenomTotal)} {sar}</span>
                    <Button
                      type="button"
                      size="sm"
                      onClick={applyDenomTotal}
                      className="h-6 text-[10px] px-2 bg-emerald-600 text-white"
                    >
                      {isAr ? "اعتماد المجموع" : "Use total"}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Variance Alert & Status */}
            {hasEnteredActual && (
              <div
                className={`p-3 rounded-xl border flex items-center justify-between ${
                  !hasVariance
                    ? "bg-emerald-500/10 border-emerald-400 text-emerald-800 dark:text-emerald-300"
                    : varianceSar > 0
                    ? "bg-amber-500/10 border-amber-400 text-amber-800 dark:text-amber-300"
                    : "bg-destructive/10 border-destructive/40 text-destructive"
                }`}
              >
                <div className="flex items-center gap-2">
                  {!hasVariance ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="h-5 w-5 text-amber-600" />
                  )}
                  <div>
                    <div className="text-xs font-semibold">
                      {!hasVariance
                        ? isAr
                          ? "الصندوق متطابق تماماً!"
                          : "Drawer balances exactly!"
                        : varianceSar > 0
                        ? isAr
                          ? "يوجد زيادة نقدية في الصندوق:"
                          : "Drawer is over by:"
                        : isAr
                          ? "يوجد عجز نقدي في الصندوق:"
                          : "Drawer is short by:"}
                    </div>
                    <div className="text-base font-extrabold font-mono mt-0.5">
                      {money(Math.abs(varianceSar))} {sar}
                    </div>
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className={
                    !hasVariance
                      ? "border-emerald-500 text-emerald-700 bg-emerald-50"
                      : "border-destructive text-destructive"
                  }
                >
                  {!hasVariance
                    ? isAr
                      ? "مطابق"
                      : "Balanced"
                    : varianceSar > 0
                      ? isAr
                        ? "زيادة"
                        : "Over"
                      : isAr
                        ? "عجز"
                        : "Short"}
                </Badge>
              </div>
            )}

            {/* Difference reason (MANDATORY if variance != 0) */}
            {hasVariance && (
              <div className="space-y-1.5 animate-in fade-in">
                <label htmlFor="shift-difference-reason" className="text-xs font-bold text-destructive block">
                  {isAr ? "سبب الفارق (إلزامي للتوثيق والاعتماد):" : "Reason for the difference (required):"}
                </label>
                <select
                  aria-label={isAr ? "أسباب شائعة للفارق" : "Common reasons"}
                  value={differenceReason}
                  onChange={(e) => setDifferenceReason(e.target.value)}
                  className="w-full h-9 rounded-md border border-destructive/60 bg-background px-3 text-xs mb-1"
                >
                  <option value="">{isAr ? "-- اختر سبب الفارق --" : "-- Choose a reason --"}</option>
                  {(isAr
                    ? [
                        "خطأ في إرجاع باقي النقود للعميل",
                        "صرف عهدة أو نثريات غير مقيدة",
                        "فارق في استلام العهدة الافتتاحية",
                        "أخرى (مذكورة بالملاحظات)",
                      ]
                    : [
                        "Wrong change given to a client",
                        "Unrecorded petty-cash payout",
                        "Opening float handed over incorrectly",
                        "Other (see notes)",
                      ]
                  ).map((reason) => (
                    <option key={reason} value={reason}>
                      {reason}
                    </option>
                  ))}
                </select>
                <Input
                  id="shift-difference-reason"
                  type="text"
                  value={differenceReason}
                  onChange={(e) => setDifferenceReason(e.target.value)}
                  placeholder={isAr ? "أو اكتب تفاصيل السبب يدوياً..." : "Or type the reason..."}
                  className="h-8 text-xs font-medium"
                />
              </div>
            )}

            {/* Supervisor Notes */}
            <div>
              <label htmlFor="shift-supervisor-notes" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "ملاحظات المشرف واعتماد الإغلاق:" : "Supervisor notes & sign-off:"}
              </label>
              <Textarea
                id="shift-supervisor-notes"
                value={supervisorNotes}
                onChange={(e) => setSupervisorNotes(e.target.value)}
                placeholder={isAr ? "أية ملاحظات إشرافية حول الوردية..." : "Any supervisor notes about this shift..."}
                className="text-xs h-16 resize-none"
              />
            </div>

            {validationError && (
              <div className="text-xs text-destructive flex items-center gap-1 font-medium">
                <AlertTriangle className="h-4 w-4" />
                {validationError}
              </div>
            )}

            <DialogFooter className="mt-4 gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isSubmitting}
                className="text-xs"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="button"
                onClick={handleCloseSubmit}
                disabled={isSubmitting}
                className="text-xs bg-destructive hover:bg-destructive/90 text-destructive-foreground font-bold px-6 h-10 flex items-center gap-1.5"
              >
                {isSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Lock className="h-4 w-4" />
                )}
                <span>
                  {isSubmitting
                    ? isAr
                      ? "جاري الإغلاق..."
                      : "Closing..."
                    : isAr
                      ? "إغلاق الوردية واعتماد التقرير"
                      : "Close shift & sign off report"}
                </span>
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

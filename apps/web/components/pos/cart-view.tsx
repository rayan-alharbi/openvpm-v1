"use client";

import React, { useEffect, useState } from "react";
import {
  ShoppingCart,
  Trash2,
  Plus,
  Minus,
  Percent,
  Lock,
  Unlock,
  PauseCircle,
  PlayCircle,
  Receipt,
  AlertCircle,
  ArrowRight,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { formatNumber, useTranslation } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import {
  exceedsCashierDiscountLimit,
  isPosApproverRole,
  lineDiscountHalalasForPercent,
  MAX_CASHIER_DISCOUNT_HALALAS,
  MAX_CASHIER_DISCOUNT_PERCENT,
  SUPERVISOR_PIN_PATTERN,
} from "@/lib/pos/discount-policy";
import type { CatalogItem } from "@/lib/catalog/types";

export interface CartLineItem {
  id: string; // unique cart line id
  catalogItemId: string;
  itemType: "product" | "service" | "package";
  name: string;
  nameAr?: string | null;
  sku?: string | null;
  barcode?: string | null;
  unitPrice: number; // in SAR
  quantity: number;
  discountPercent: number; // e.g. 10 for 10%
  discountAmount: number; // in SAR
  taxable: boolean;
  taxRate: number; // 0.15
  isTaxInclusive: boolean;
  /** Catalog VAT category, sent to checkout so zero-rated/exempt items are not taxed. */
  taxCategory?: CatalogItem["taxCategory"];
  inventoryTracked?: boolean;
  supervisorApproved?: boolean;
}

/** A supervisor's PIN approval, verified by the server, for the current sale. */
export interface SupervisorApproval {
  supervisorId: string;
  supervisorName: string;
  supervisorPin: string;
}

export interface CartTotals {
  itemCount: number;
  subtotal: number; // before discount & tax
  discountTotal: number;
  /** Net of VAT, after discounts (all tax categories). */
  taxableSubtotal: number;
  vatTotal: number;
  grandTotal: number;
  /** The same figures in halalas — exact integers, matching the server invoice. */
  subtotalHalalas: number;
  discountTotalHalalas: number;
  taxableSubtotalHalalas: number;
  vatTotalHalalas: number;
  grandTotalHalalas: number;
}

/** One cart line priced in halalas, the way the checkout engine prices it. */
export interface CartLineAmounts {
  unitPriceHalalas: number;
  grossHalalas: number;
  discountHalalas: number;
  /** Gross minus discount (the amount the customer pays before any added VAT). */
  netHalalas: number;
  /** Line amount excluding VAT. */
  baseHalalas: number;
  vatHalalas: number;
  /** What the customer pays for the line, VAT included. */
  totalHalalas: number;
}

export interface CartViewProps {
  items: CartLineItem[];
  onUpdateQuantity: (lineId: string, quantity: number) => void;
  onRemoveItem: (lineId: string) => void;
  onUpdateDiscount: (
    lineId: string,
    discountPercent: number,
    approval?: SupervisorApproval,
  ) => void;
  /** Supervisor approval already granted for this sale, if any. */
  approval?: SupervisorApproval | null;
  onClearCart: () => void;
  onCheckout: () => void;
  onParkCart?: () => void;
  onRestoreParked?: () => void;
  hasParkedCarts?: boolean;
  className?: string;
  userRole?: string;
}

/**
 * Only standard-rated lines carry 15% VAT. Zero-rated and exempt catalog items
 * can still be stored with taxable=true, so the category decides — the same
 * rule as lib/catalog/policy.ts and the server checkout engine.
 */
export function lineChargesVat(item: Pick<CartLineItem, "taxable" | "taxCategory">): boolean {
  return Boolean(item.taxable) && (item.taxCategory ?? "standard_15") === "standard_15";
}

/** VAT category sent to checkout: never tax a line the cart priced as non-taxable. */
export function checkoutTaxCategory(
  item: Pick<CartLineItem, "taxable" | "taxCategory">,
): NonNullable<CartLineItem["taxCategory"]> {
  if (item.taxable) return item.taxCategory ?? "standard_15";
  return item.taxCategory && item.taxCategory !== "standard_15" ? item.taxCategory : "exempt";
}

function lineUnitPriceHalalas(item: Pick<CartLineItem, "unitPrice">): number {
  const halalas = Math.round((Number(item.unitPrice) || 0) * 100);
  return halalas > 0 ? halalas : 0;
}

/** Gross line amount: unit price × quantity (up to 3 decimals), rounded half up like checkout. */
function lineGrossHalalas(unitPriceHalalas: number, quantity: number): number {
  const scaledQty = Math.round((Number(quantity) || 0) * 1000);
  if (scaledQty <= 0) return 0;
  return Math.round((unitPriceHalalas * scaledQty) / 1000);
}

/**
 * The line discount in halalas that the cart shows AND sends to checkout.
 * A percent discount wins; otherwise a fixed SAR discount, never above the line.
 */
export function cartLineDiscountHalalas(
  item: Pick<CartLineItem, "unitPrice" | "quantity" | "discountPercent" | "discountAmount">,
): number {
  const unitPriceHalalas = lineUnitPriceHalalas(item);
  const gross = lineGrossHalalas(unitPriceHalalas, item.quantity);
  let discount = 0;
  if (item.discountPercent > 0) {
    discount = lineDiscountHalalasForPercent(unitPriceHalalas, item.quantity, item.discountPercent);
  } else if (item.discountAmount > 0) {
    discount = Math.round(item.discountAmount * 100);
  }
  return Math.min(Math.max(0, discount), gross);
}

/**
 * Price one line in integer halalas with the same rules as the server's Saudi
 * VAT engine (lib/billing/saudi-tax.ts): tax-inclusive base = round(net × 100/115),
 * tax-exclusive VAT = round(net × 15%), and VAT only on standard-rated lines.
 */
export function calculateCartLineAmounts(item: CartLineItem): CartLineAmounts {
  const unitPriceHalalas = lineUnitPriceHalalas(item);
  const grossHalalas = lineGrossHalalas(unitPriceHalalas, item.quantity);
  const discountHalalas = cartLineDiscountHalalas(item);
  const netHalalas = grossHalalas - discountHalalas;

  if (!lineChargesVat(item)) {
    return {
      unitPriceHalalas,
      grossHalalas,
      discountHalalas,
      netHalalas,
      baseHalalas: netHalalas,
      vatHalalas: 0,
      totalHalalas: netHalalas,
    };
  }

  if (item.isTaxInclusive) {
    const baseHalalas = Math.round((netHalalas * 20) / 23); // net × 10000 / 11500
    return {
      unitPriceHalalas,
      grossHalalas,
      discountHalalas,
      netHalalas,
      baseHalalas,
      vatHalalas: netHalalas - baseHalalas,
      totalHalalas: netHalalas,
    };
  }

  const vatHalalas = Math.round((netHalalas * 3) / 20); // net × 1500 / 10000
  return {
    unitPriceHalalas,
    grossHalalas,
    discountHalalas,
    netHalalas,
    baseHalalas: netHalalas,
    vatHalalas,
    totalHalalas: netHalalas + vatHalalas,
  };
}

export function calculateCartTotals(items: CartLineItem[]): CartTotals {
  let itemCount = 0;
  let subtotalHalalas = 0;
  let discountTotalHalalas = 0;
  let taxableSubtotalHalalas = 0;
  let vatTotalHalalas = 0;
  let grandTotalHalalas = 0;

  for (const item of items) {
    itemCount += item.quantity;
    const line = calculateCartLineAmounts(item);
    subtotalHalalas += line.grossHalalas;
    discountTotalHalalas += line.discountHalalas;
    taxableSubtotalHalalas += line.baseHalalas;
    vatTotalHalalas += line.vatHalalas;
    grandTotalHalalas += line.totalHalalas;
  }

  return {
    itemCount,
    subtotal: subtotalHalalas / 100,
    discountTotal: discountTotalHalalas / 100,
    taxableSubtotal: taxableSubtotalHalalas / 100,
    vatTotal: vatTotalHalalas / 100,
    grandTotal: grandTotalHalalas / 100,
    subtotalHalalas,
    discountTotalHalalas,
    taxableSubtotalHalalas,
    vatTotalHalalas,
    grandTotalHalalas,
  };
}

/** Halalas → "1,234.50" with Latin digits in both languages (matches receipts). */
export function formatSarAmount(halalas: number, locale: string): string {
  return formatNumber(halalas / 100, locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function CartView({
  items,
  onUpdateQuantity,
  onRemoveItem,
  onUpdateDiscount,
  onClearCart,
  onCheckout,
  onParkCart,
  onRestoreParked,
  hasParkedCarts = false,
  className = "",
  userRole = "cashier",
  approval = null,
}: CartViewProps) {
  const { t, locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const totals = calculateCartTotals(items);

  // Discount modal state for line item
  const [editingDiscountLine, setEditingDiscountLine] = useState<CartLineItem | null>(null);
  const [discountInput, setDiscountInput] = useState<string>("0");
  const [supervisorId, setSupervisorId] = useState<string>("");
  const [supervisorPin, setSupervisorPin] = useState<string>("");
  const [pinError, setPinError] = useState<string | null>(null);

  const discountPct = parseFloat(discountInput) || 0;
  // Would the whole sale, with this line's new discount, exceed the cashier
  // limit? Same rule the server applies at checkout.
  const needsApproval =
    Boolean(editingDiscountLine) &&
    !isPosApproverRole(userRole) &&
    !approval &&
    exceedsCashierDiscountLimit(
      items.map((line) => {
        const edited =
          line.id === editingDiscountLine?.id ? { ...line, discountPercent: discountPct } : line;
        return {
          unitPriceHalalas: Math.round(line.unitPrice * 100),
          quantity: line.quantity,
          lineDiscountHalalas: cartLineDiscountHalalas(edited),
        };
      }),
    );

  const approversQuery = trpc.pos.listApprovers.useQuery(undefined, {
    enabled: needsApproval,
    staleTime: 60_000,
  });
  const approvers = (approversQuery.data ?? []).filter((a) => a.hasPin);
  const verifyApproval = trpc.pos.verifyApproval.useMutation();

  const openDiscountDialog = (line: CartLineItem) => {
    setEditingDiscountLine(line);
    setDiscountInput(String(line.discountPercent || 0));
    setSupervisorId("");
    setSupervisorPin("");
    setPinError(null);
  };

  const handleApplyDiscount = async () => {
    if (!editingDiscountLine) return;
    const pct = discountPct;
    if (pct < 0 || pct > 100) {
      setPinError(
        isAr ? "نسبة الخصم يجب أن تكون بين 0% و 100%" : "Discount must be between 0% and 100%"
      );
      return;
    }

    if (!needsApproval) {
      onUpdateDiscount(editingDiscountLine.id, pct);
      setEditingDiscountLine(null);
      return;
    }

    const supervisor = approvers.find((a) => a.id === supervisorId);
    if (!supervisor) {
      setPinError(isAr ? "اختر المشرف الذي سيعتمد الخصم." : "Choose the supervisor approving this discount.");
      return;
    }
    if (!SUPERVISOR_PIN_PATTERN.test(supervisorPin)) {
      setPinError(isAr ? "رمز المشرف من 4 إلى 8 أرقام." : "The supervisor PIN is 4 to 8 digits.");
      return;
    }

    try {
      await verifyApproval.mutateAsync({ supervisorId: supervisor.id, supervisorPin });
    } catch (err) {
      const code = (err as { data?: { code?: string } })?.data?.code;
      setSupervisorPin("");
      setPinError(
        code === "TOO_MANY_REQUESTS"
          ? isAr
            ? "محاولات كثيرة. انتظر بضع دقائق ثم أعد المحاولة."
            : "Too many attempts. Wait a few minutes and try again."
          : isAr
            ? "لم تُقبل الموافقة. تحقق من المشرف والرمز."
            : "Approval was not accepted. Check the supervisor and PIN."
      );
      return;
    }

    onUpdateDiscount(editingDiscountLine.id, pct, {
      supervisorId: supervisor.id,
      supervisorName: supervisor.name,
      supervisorPin,
    });
    setEditingDiscountLine(null);
  };

  return (
    <div
      className={`flex flex-col h-full bg-card rounded-xl border border-border shadow-xs overflow-hidden ${className}`}
      dir={dir}
    >
      {/* Header */}
      <div className="flex items-center justify-between p-3.5 border-b border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-primary text-primary-foreground">
            <ShoppingCart className="h-4 w-4" />
          </div>
          <div>
            <span className="font-bold text-sm text-foreground">
              {isAr ? "سلة المبيعات" : t.pos.cart.title}
            </span>
            <span className="text-xs text-muted-foreground ms-2">
              ({items.length} {isAr ? (items.length === 1 ? "بند" : "بنود") : items.length === 1 ? "item" : "items"})
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {onParkCart && items.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onParkCart}
              title={isAr ? "تعليق الفاتورة مؤقتاً للعودة إليها لاحقاً" : "Park cart to resume later"}
              className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <PauseCircle className="h-4 w-4 me-1 text-warning" />
              {isAr ? "تعليق" : "Park"}
            </Button>
          )}

          {hasParkedCarts && onRestoreParked && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRestoreParked}
              title={isAr ? "استرجاع الفواتير المعلقة" : "Restore parked carts"}
              className="h-8 px-2.5 text-xs border-warning/40 text-warning bg-warning-subtle font-semibold"
            >
              <PlayCircle className="h-4 w-4 me-1" />
              {isAr ? "المعلقة" : "Parked"}
            </Button>
          )}

          {items.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClearCart}
              className="h-8 px-2.5 text-xs text-destructive hover:bg-destructive/10"
              title={isAr ? "مسح كامل السلة" : "Clear cart"}
              aria-label={isAr ? "مسح كامل السلة" : "Clear cart"}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* Cart Items List */}
      <div className="flex-1 overflow-y-auto p-2.5 divide-y divide-border/50 min-h-[220px]">
        {items.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full min-h-[200px] text-center text-muted-foreground p-6">
            <div className="p-3 rounded-full bg-muted/60 mb-2">
              <ShoppingCart className="h-8 w-8 stroke-[1.5] text-muted-foreground/60" />
            </div>
            <p className="font-semibold text-foreground text-sm">
              {isAr ? "السلة فارغة" : "Cart is empty"}
            </p>
            <p className="text-xs text-muted-foreground mt-1 max-w-[200px]">
              {isAr
                ? "امسح الباركود بجهاز القارئ أو انقر على الأصناف لإضافتها إلى السلة."
                : "Scan a barcode or click catalog items to add them to the cart."}
            </p>
          </div>
        ) : (
          items.map((item) => {
            // Same halala-exact amounts the totals and checkout use.
            const amounts = calculateCartLineAmounts(item);

            return (
              <div
                key={item.id}
                className="py-2.5 px-1.5 flex flex-col gap-1.5 group hover:bg-accent/20 rounded transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1">
                    <div className="font-bold text-xs text-foreground leading-snug">
                      {isAr ? item.nameAr || item.name : item.name || item.nameAr}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5">
                      <span className="font-mono">
                        {formatSarAmount(amounts.unitPriceHalalas, locale)} {isAr ? "ر.س / وحدة" : "SAR / unit"}
                      </span>
                      {item.discountPercent > 0 && (
                        <Badge
                          variant="secondary"
                          className="text-[10px] px-1 py-0 bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 border-0"
                        >
                          {isAr ? `خصم ${item.discountPercent}%` : `${item.discountPercent}% off`}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* Line Total */}
                  <div className="text-end shrink-0">
                    <div className="font-bold text-xs text-foreground">
                      {formatSarAmount(amounts.netHalalas, locale)} {isAr ? "ر.س" : "SAR"}
                    </div>
                    {amounts.discountHalalas > 0 && (
                      <div className="text-[10px] text-muted-foreground line-through">
                        {formatSarAmount(amounts.grossHalalas, locale)} {isAr ? "ر.س" : "SAR"}
                      </div>
                    )}
                  </div>
                </div>

                {/* Quantity Stepper and Actions */}
                <div className="flex items-center justify-between mt-1 pt-1 border-t border-border/30">
                  <div className="flex items-center gap-1">
                    {/* Stepper */}
                    <div className="flex items-center border border-border rounded-md bg-background">
                      <button
                        type="button"
                        onClick={() => onUpdateQuantity(item.id, Math.max(1, item.quantity - 1))}
                        disabled={item.quantity <= 1}
                        aria-label={isAr ? "تقليل الكمية" : "Decrease quantity"}
                        className="h-9 w-9 flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-40 transition-colors"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <QuantityInput
                        quantity={item.quantity}
                        label={
                          isAr
                            ? `كمية ${item.nameAr || item.name}`
                            : `Quantity of ${item.name || item.nameAr}`
                        }
                        onCommit={(qty) => onUpdateQuantity(item.id, qty)}
                      />
                      <button
                        type="button"
                        onClick={() => onUpdateQuantity(item.id, item.quantity + 1)}
                        aria-label={isAr ? "زيادة الكمية" : "Increase quantity"}
                        className="h-9 w-9 flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>

                    {/* Quick discount button */}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => openDiscountDialog(item)}
                      className={`h-7 px-2 text-xs ${
                        item.discountPercent > 0
                          ? "text-red-600 font-bold bg-red-50 dark:bg-red-950/40"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <Percent className="h-3 w-3 me-0.5" />
                      {item.discountPercent > 0 ? `${item.discountPercent}%` : isAr ? "خصم" : "Discount"}
                    </Button>
                  </div>

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => onRemoveItem(item.id)}
                    aria-label={isAr ? "حذف العنصر من السلة" : "Remove item from cart"}
                    className="h-9 w-9 text-muted-foreground hover:text-destructive transition-colors"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Cart Summary Totals & Checkout Button */}
      <div className="p-3.5 bg-muted/20 border-t border-border space-y-2">
        <div className="space-y-1.5 text-xs">
          <div className="flex justify-between text-muted-foreground">
            <span>{isAr ? "المجموع قبل الضريبة:" : "Subtotal (excl. VAT):"}</span>
            <span className="font-mono">{formatSarAmount(totals.taxableSubtotalHalalas, locale)} {isAr ? "ر.س" : "SAR"}</span>
          </div>

          {totals.discountTotal > 0 && (
            <div className="flex justify-between text-destructive font-medium">
              <span>{isAr ? "إجمالي الخصومات:" : "Discounts:"}</span>
              <span className="font-mono">-{formatSarAmount(totals.discountTotalHalalas, locale)} {isAr ? "ر.س" : "SAR"}</span>
            </div>
          )}

          <div className="flex justify-between text-muted-foreground">
            <span>{isAr ? "ضريبة القيمة المضافة (15%):" : "VAT (15%):"}</span>
            <span className="font-mono">{formatSarAmount(totals.vatTotalHalalas, locale)} {isAr ? "ر.س" : "SAR"}</span>
          </div>

          <div className="flex justify-between items-baseline pt-2 border-t border-border/80 font-bold text-base text-foreground">
            <span>{isAr ? "المبلغ الإجمالي:" : "Grand Total:"}</span>
            <div className="text-end">
              <span className="text-xl text-primary font-mono tracking-tight">
                {formatSarAmount(totals.grandTotalHalalas, locale)}
              </span>
              <span className="text-xs font-normal text-muted-foreground ms-1">{isAr ? "ر.س" : "SAR"}</span>
            </div>
          </div>
        </div>

        {/* Big Checkout Button */}
        <Button
          type="button"
          onClick={onCheckout}
          disabled={items.length === 0}
          className="w-full h-12 text-base font-bold bg-primary hover:bg-primary/90 text-primary-foreground shadow-md active:scale-[0.99] transition-all flex items-center justify-between px-4 mt-2"
        >
          <div className="flex items-center gap-1.5">
            <Receipt className="h-5 w-5" />
            <span>{isAr ? "إتمام الدفع" : t.pos.cart.checkout}</span>
            <span className="text-[11px] font-normal opacity-80 px-1.5 py-0.5 rounded bg-black/20 font-mono">
              [F4]
            </span>
          </div>
          <span className="font-mono text-lg">{formatSarAmount(totals.grandTotalHalalas, locale)} {isAr ? "ر.س" : "SAR"}</span>
        </Button>
      </div>

      {/* Line Discount Permission Dialog */}
      <Dialog open={Boolean(editingDiscountLine)} onOpenChange={(open) => !open && setEditingDiscountLine(null)}>
        <DialogContent className="sm:max-w-md" dir={dir}>
          <DialogHeader>
            <DialogTitle className="text-sm font-bold flex items-center gap-2">
              <Percent className="h-4 w-4 text-primary" />
              {isAr ? "تطبيق خصم على البند:" : "Apply line discount:"}{" "}
              {isAr
                ? editingDiscountLine?.nameAr || editingDiscountLine?.name
                : editingDiscountLine?.name || editingDiscountLine?.nameAr}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div>
              <label htmlFor="pos-line-discount" className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "نسبة الخصم المئوية (%)" : "Discount percentage (%)"}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="pos-line-discount"
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  value={discountInput}
                  onChange={(e) => {
                    setDiscountInput(e.target.value);
                    setPinError(null);
                  }}
                  className="h-10 text-center font-bold font-mono text-base"
                />
                <div className="flex gap-1">
                  {[5, 10, 15, 20].map((quick) => (
                    <Button
                      key={quick}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setDiscountInput(String(quick));
                        setPinError(null);
                      }}
                      className="h-10 text-xs px-2.5 font-bold"
                    >
                      {quick}%
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            {approval && !isPosApproverRole(userRole) && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Unlock className="h-3.5 w-3.5 text-success" />
                {isAr
                  ? `هذه العملية معتمدة من ${approval.supervisorName}`
                  : `This sale is approved by ${approval.supervisorName}`}
              </p>
            )}

            {/* Over the cashier limit: a supervisor approves with their own PIN */}
            {needsApproval && (
              <div className="space-y-3 rounded-lg border border-warning/30 bg-warning-subtle p-3">
                <div className="flex items-start gap-1.5 text-xs font-bold text-warning-subtle-foreground">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  {isAr
                    ? `يتجاوز الخصم حد الكاشير (${MAX_CASHIER_DISCOUNT_PERCENT}% أو ${MAX_CASHIER_DISCOUNT_HALALAS / 100} ر.س). يلزم اعتماد مشرف.`
                    : `This discount is over the cashier limit (${MAX_CASHIER_DISCOUNT_PERCENT}% or ${MAX_CASHIER_DISCOUNT_HALALAS / 100} SAR). A supervisor must approve it.`}
                </div>

                {approversQuery.isLoading ? (
                  <p className="text-xs text-muted-foreground">
                    {isAr ? "جارٍ تحميل المشرفين..." : "Loading supervisors..."}
                  </p>
                ) : approversQuery.error ? (
                  <div className="flex items-center gap-2">
                    <p className="text-xs text-destructive">
                      {isAr ? "تعذر تحميل قائمة المشرفين." : "Could not load supervisors."}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => void approversQuery.refetch()}
                    >
                      {isAr ? "إعادة المحاولة" : "Retry"}
                    </Button>
                  </div>
                ) : approvers.length === 0 ? (
                  <p className="text-xs text-warning-subtle-foreground">
                    {isAr
                      ? "لم يضبط أي مشرف رمز اعتماد بعد. يمكن للمدير ضبطه من زر «رموز الاعتماد» في شاشة نقطة البيع."
                      : "No supervisor has set an approval PIN yet. An admin or manager can set one from Approval PINs on the POS screen."}
                  </p>
                ) : (
                  <>
                    <div>
                      <label htmlFor="pos-approver" className="mb-1 block text-xs font-semibold text-foreground">
                        {isAr ? "المشرف" : "Supervisor"}
                      </label>
                      <select
                        id="pos-approver"
                        value={supervisorId}
                        onChange={(e) => {
                          setSupervisorId(e.target.value);
                          setPinError(null);
                        }}
                        className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <option value="">{isAr ? "اختر المشرف" : "Choose supervisor"}</option>
                        {approvers.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="pos-approver-pin" className="mb-1 block text-xs font-semibold text-foreground">
                        {isAr ? "رمز المشرف" : "Supervisor PIN"}
                      </label>
                      <Input
                        id="pos-approver-pin"
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={8}
                        value={supervisorPin}
                        onChange={(e) => {
                          setSupervisorPin(e.target.value.replace(/\D/g, ""));
                          setPinError(null);
                        }}
                        className="h-10 text-center font-mono text-base tracking-widest"
                      />
                      <p className="mt-1 text-[11px] text-warning-subtle-foreground/90">
                        {isAr ? "يُدخله المشرف بنفسه." : "The supervisor enters it themselves."}
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}

            {pinError && (
              <div className="text-xs text-destructive flex items-center gap-1 font-medium">
                <AlertCircle className="h-3.5 w-3.5" />
                {pinError}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditingDiscountLine(null)}
              className="text-xs"
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
            <Button
              type="button"
              onClick={() => void handleApplyDiscount()}
              disabled={verifyApproval.isPending || (needsApproval && approvers.length === 0)}
              className="text-xs"
            >
              {verifyApproval.isPending
                ? isAr
                  ? "جارٍ التحقق..."
                  : "Checking..."
                : needsApproval
                  ? isAr
                    ? "اعتماد وتطبيق الخصم"
                    : "Approve and apply"
                  : isAr
                    ? "تطبيق الخصم"
                    : "Apply discount"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Quantity field that lets the cashier clear it and type a new number. Parsing
 * on every keystroke turned an emptied field into 1, so typing "5" gave 15.
 */
function QuantityInput({
  quantity,
  label,
  onCommit,
}: {
  quantity: number;
  label: string;
  onCommit: (quantity: number) => void;
}) {
  const [draft, setDraft] = useState<string>(String(quantity));
  useEffect(() => {
    setDraft(String(quantity));
  }, [quantity]);

  const commit = () => {
    // Focus and blur without typing must not round a fractional quantity.
    if (draft === String(quantity)) return;
    const parsed = parseInt(draft, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      if (parsed !== quantity) onCommit(parsed);
      setDraft(String(parsed));
    } else {
      setDraft(String(quantity));
    }
  };

  return (
    <input
      type="number"
      min="1"
      step="1"
      inputMode="numeric"
      aria-label={label}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const parsed = parseInt(e.target.value, 10);
        if (Number.isFinite(parsed) && parsed >= 1) onCommit(parsed);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
      className="w-10 h-9 text-center text-xs font-bold tabular-data bg-transparent border-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
    />
  );
}

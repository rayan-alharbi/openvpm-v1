"use client";

import React, { useState } from "react";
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
import { useTranslation } from "@/lib/i18n";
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
  inventoryTracked?: boolean;
  supervisorApproved?: boolean;
}

export interface CartTotals {
  itemCount: number;
  subtotal: number; // before discount & tax
  discountTotal: number;
  taxableSubtotal: number;
  vatTotal: number;
  grandTotal: number;
}

export interface CartViewProps {
  items: CartLineItem[];
  onUpdateQuantity: (lineId: string, quantity: number) => void;
  onRemoveItem: (lineId: string) => void;
  onUpdateDiscount: (lineId: string, discountPercent: number, supervisorPin?: string) => void;
  onClearCart: () => void;
  onCheckout: () => void;
  onParkCart?: () => void;
  onRestoreParked?: () => void;
  hasParkedCarts?: boolean;
  className?: string;
  userRole?: string;
}

export function calculateCartTotals(items: CartLineItem[]): CartTotals {
  let subtotal = 0;
  let discountTotal = 0;
  let vatTotal = 0;
  let grandTotal = 0;
  let itemCount = 0;

  for (const item of items) {
    itemCount += item.quantity;
    const baseLine = item.unitPrice * item.quantity;
    subtotal += baseLine;

    // Discount
    let lineDiscount = 0;
    if (item.discountPercent > 0) {
      lineDiscount = (baseLine * item.discountPercent) / 100;
    } else if (item.discountAmount > 0) {
      lineDiscount = Math.min(item.discountAmount, baseLine);
    }
    discountTotal += lineDiscount;

    const discountedLine = Math.max(0, baseLine - lineDiscount);

    // VAT 15% Calculation (Saudi VAT standard)
    if (item.taxable) {
      if (item.isTaxInclusive) {
        // Tax is embedded in the price
        const net = discountedLine / 1.15;
        const tax = discountedLine - net;
        vatTotal += tax;
        grandTotal += discountedLine;
      } else {
        // Tax added on top
        const tax = discountedLine * 0.15;
        vatTotal += tax;
        grandTotal += discountedLine + tax;
      }
    } else {
      grandTotal += discountedLine;
    }
  }

  // Taxable subtotal is grandTotal - vatTotal
  const taxableSubtotal = grandTotal - vatTotal;

  return {
    itemCount,
    subtotal: Math.round(subtotal * 100) / 100,
    discountTotal: Math.round(discountTotal * 100) / 100,
    taxableSubtotal: Math.round(taxableSubtotal * 100) / 100,
    vatTotal: Math.round(vatTotal * 100) / 100,
    grandTotal: Math.round(grandTotal * 100) / 100,
  };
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
}: CartViewProps) {
  const { t, locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const totals = calculateCartTotals(items);

  // Discount modal state for line item
  const [editingDiscountLine, setEditingDiscountLine] = useState<CartLineItem | null>(null);
  const [discountInput, setDiscountInput] = useState<string>("0");
  const [supervisorPin, setSupervisorPin] = useState<string>("");
  const [pinError, setPinError] = useState<string | null>(null);

  const openDiscountDialog = (line: CartLineItem) => {
    setEditingDiscountLine(line);
    setDiscountInput(String(line.discountPercent || 0));
    setSupervisorPin("");
    setPinError(null);
  };

  const handleApplyDiscount = () => {
    if (!editingDiscountLine) return;
    const pct = parseFloat(discountInput) || 0;
    if (pct < 0 || pct > 100) {
      setPinError(
        isAr ? "نسبة الخصم يجب أن تكون بين 0% و 100%" : "Discount must be between 0% and 100%"
      );
      return;
    }

    // Permission check: discounts > 15% require supervisor/manager authorization (verified server-side on checkout)
    const isSupervisorOrAdmin =
      userRole === "admin" || userRole === "manager" || userRole === "supervisor";
    if (pct > 15 && !isSupervisorOrAdmin) {
      if (!supervisorPin || supervisorPin.trim().length < 4) {
        setPinError(
          isAr
            ? "يتطلب الخصم الأكبر من 15% إدخال رمز المشرف (4 أرقام على الأقل)."
            : "Discounts over 15% require a supervisor PIN (at least 4 digits)."
        );
        return;
      }
    }

    onUpdateDiscount(editingDiscountLine.id, pct, supervisorPin);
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
            const lineBase = item.unitPrice * item.quantity;
            const discountVal = (lineBase * (item.discountPercent || 0)) / 100;
            const lineTotal = lineBase - discountVal;

            return (
              <div
                key={item.id}
                className="py-2.5 px-1.5 flex flex-col gap-1.5 group hover:bg-accent/20 rounded transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1">
                    <div className="font-bold text-xs text-foreground leading-snug">
                      {item.nameAr || item.name}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5">
                      <span className="font-mono">{item.unitPrice.toFixed(2)} ر.س / وحدة</span>
                      {item.discountPercent > 0 && (
                        <Badge
                          variant="secondary"
                          className="text-[10px] px-1 py-0 bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 border-0"
                        >
                          خصم {item.discountPercent}%
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* Line Total */}
                  <div className="text-end shrink-0">
                    <div className="font-bold text-xs text-foreground">
                      {lineTotal.toFixed(2)} ر.س
                    </div>
                    {item.discountPercent > 0 && (
                      <div className="text-[10px] text-muted-foreground line-through">
                        {lineBase.toFixed(2)} ر.س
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
                        aria-label="تقليل الكمية"
                        className="h-9 w-9 flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-40 transition-colors"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <input
                        type="number"
                        min="1"
                        aria-label={`كمية ${item.nameAr || item.name}`}
                        value={item.quantity}
                        onChange={(e) => {
                          const val = parseInt(e.target.value) || 1;
                          onUpdateQuantity(item.id, Math.max(1, val));
                        }}
                        className="w-10 h-9 text-center text-xs font-bold tabular-data bg-transparent border-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <button
                        type="button"
                        onClick={() => onUpdateQuantity(item.id, item.quantity + 1)}
                        aria-label="زيادة الكمية"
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
                      {item.discountPercent > 0 ? `${item.discountPercent}%` : "خصم"}
                    </Button>
                  </div>

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => onRemoveItem(item.id)}
                    aria-label="حذف العنصر من السلة"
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
            <span>{isAr ? "المجموع الخاضع للضريبة:" : "Taxable Subtotal:"}</span>
            <span className="font-mono">{totals.taxableSubtotal.toFixed(2)} {isAr ? "ر.س" : "SAR"}</span>
          </div>

          {totals.discountTotal > 0 && (
            <div className="flex justify-between text-destructive font-medium">
              <span>{isAr ? "إجمالي الخصومات:" : "Discounts:"}</span>
              <span className="font-mono">-{totals.discountTotal.toFixed(2)} {isAr ? "ر.س" : "SAR"}</span>
            </div>
          )}

          <div className="flex justify-between text-muted-foreground">
            <span>{isAr ? "ضريبة القيمة المضافة (15%):" : "VAT (15%):"}</span>
            <span className="font-mono">{totals.vatTotal.toFixed(2)} {isAr ? "ر.س" : "SAR"}</span>
          </div>

          <div className="flex justify-between items-baseline pt-2 border-t border-border/80 font-bold text-base text-foreground">
            <span>{isAr ? "المبلغ الإجمالي:" : "Grand Total:"}</span>
            <div className="text-end">
              <span className="text-xl text-primary font-mono tracking-tight">
                {totals.grandTotal.toFixed(2)}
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
          <span className="font-mono text-lg">{totals.grandTotal.toFixed(2)} {isAr ? "ر.س" : "SAR"}</span>
        </Button>
      </div>

      {/* Line Discount Permission Dialog */}
      <Dialog open={Boolean(editingDiscountLine)} onOpenChange={(open) => !open && setEditingDiscountLine(null)}>
        <DialogContent className="sm:max-w-md" dir={dir}>
          <DialogHeader>
            <DialogTitle className="text-sm font-bold flex items-center gap-2">
              <Percent className="h-4 w-4 text-primary" />
              {isAr ? "تطبيق خصم على البند:" : "Apply line discount:"} {editingDiscountLine?.nameAr || editingDiscountLine?.name}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div>
              <label className="text-xs font-semibold text-foreground mb-1 block">
                {isAr ? "نسبة الخصم المئوية (%)" : "Discount percentage (%)"}
              </label>
              <div className="flex items-center gap-2">
                <Input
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
                      onClick={() => setDiscountInput(String(quick))}
                      className="h-10 text-xs px-2.5 font-bold"
                    >
                      {quick}%
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            {/* Supervisor PIN required if discount > 15% and user is not admin/manager */}
            {(parseFloat(discountInput) || 0) > 15 &&
              userRole !== "admin" &&
              userRole !== "manager" && (
              <div className="p-3 rounded-lg border border-warning/30 bg-warning-subtle space-y-2 animate-in fade-in">
                <div className="flex items-center gap-1.5 text-xs font-bold text-warning-subtle-foreground">
                  <ShieldAlert className="h-4 w-4 text-warning" />
                  {isAr ? "يتطلب موافقة المشرف (الخصم يتجاوز 15%)" : "Supervisor approval required (discount > 15%)"}
                </div>
                <p className="text-[11px] text-warning-subtle-foreground/90">
                  {isAr ? "أدخل رمز المرور الإشرافي لاعتماد الخصم التجاري لهذا البند:" : "Enter supervisor PIN to authorize this line discount:"}
                </p>
                <Input
                  type="password"
                  placeholder={isAr ? "أدخل الرمز السري للمشرف..." : "Enter supervisor PIN..."}
                  value={supervisorPin}
                  onChange={(e) => {
                    setSupervisorPin(e.target.value);
                    setPinError(null);
                  }}
                  className="h-9 text-center font-mono text-sm"
                />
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
              إلغاء
            </Button>
            <Button
              type="button"
              onClick={handleApplyDiscount}
              className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              تطبيق الخصم
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

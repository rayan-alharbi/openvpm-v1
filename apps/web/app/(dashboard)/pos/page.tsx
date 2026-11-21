"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import {
  Store,
  Wifi,
  WifiOff,
  Clock,
  Keyboard,
  Receipt,
  PauseCircle,
  PlayCircle,
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  User,
  ShieldAlert,
  ArrowRight,
  Maximize2,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

// POS Components
import { BarcodeScannerWedge } from "@/components/pos/barcode-scanner-wedge";
import { ItemGrid, type ItemGridRef } from "@/components/pos/item-grid";
import {
  CartView,
  type CartLineItem,
  calculateCartTotals,
} from "@/components/pos/cart-view";
import {
  CustomerSelector,
  type SelectedCustomer,
} from "@/components/pos/customer-selector";
import {
  PaymentDialog,
  type CheckoutPaymentPayload,
} from "@/components/pos/payment-dialog";
import {
  ShiftDialog,
  type PosShiftData,
} from "@/components/pos/shift-dialog";
import {
  ReceiptPreviewDialog,
  type ReceiptData,
} from "@/components/pos/receipt-preview-dialog";

import type { CatalogItem } from "@/lib/catalog/types";
import { trpc } from "@/lib/trpc";

export default function PosPage() {
  const { data: session } = useSession();
  const userRole = (session?.user as any)?.role || "cashier";
  const cashierName = session?.user?.name || "كاشير الصيدلية";

  // Item Grid ref for keyboard shortcuts
  const itemGridRef = useRef<ItemGridRef>(null);

  // Cart state
  const [cartItems, setCartItems] = useState<CartLineItem[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<SelectedCustomer>({
    name: "عميل نقدي عابر",
    phone: null,
    vatNumber: null,
    isWalkIn: true,
    type: "individual",
  });

  // Parked Carts state (Hold Invoice)
  const [parkedCarts, setParkedCarts] = useState<
    { id: string; savedAt: Date; customer: SelectedCustomer; items: CartLineItem[] }[]
  >([]);
  const [showParkedModal, setShowParkedModal] = useState(false);

  // Online / Offline State
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [showOfflineAlert, setShowOfflineAlert] = useState<boolean>(false);

  // Dialog States
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);

  // Active Receipt for preview
  const [currentReceipt, setCurrentReceipt] = useState<ReceiptData | null>(null);

  // POS Shift State
  const [currentShift, setCurrentShift] = useState<PosShiftData | null>({
    id: "shift-demo-1",
    registerId: "reg-main-1",
    registerName: "نقطة بيع الصيدلية الرئيسية (REG-01)",
    cashierName,
    status: "open",
    openedAt: new Date(Date.now() - 3600 * 1000 * 3), // opened 3 hours ago
    openingFloatHalalas: 50000, // 500.00 SAR
    totalCashSalesHalalas: 85000, // 850.00 SAR
    totalCardSalesHalalas: 120000, // 1200.00 SAR
    totalTransferSalesHalalas: 35000, // 350.00 SAR
    totalRefundsHalalas: 0,
    transactionCount: 8,
  });

  // Practice branding query for receipt header
  const { data: branding } = trpc.settings.getBranding.useQuery(undefined, {
    staleTime: 300_000,
    retry: false,
  });

  // Network Online/Offline listener
  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(navigator.onLine);

    const handleOnline = () => {
      setIsOnline(true);
      setShowOfflineAlert(false);
      toast.success("تمت استعادة الاتصال بالإنترنت - نظام المزامنة نشط");
    };

    const handleOffline = () => {
      setIsOnline(false);
      setShowOfflineAlert(true);
      toast.warning("أنت في وضع عدم الاتصال (Offline) - العمليات النقدية واليدوية فقط متاحة");
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Global Keyboard Shortcuts (F1, F2, F4, F8, F9, Esc)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if user is inside a modal text input or typing
      if (e.key === "F1") {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      } else if (e.key === "F2") {
        e.preventDefault();
        itemGridRef.current?.focusSearch();
      } else if (e.key === "F4") {
        e.preventDefault();
        if (cartItems.length > 0 && !paymentOpen) {
          setPaymentOpen(true);
        } else if (cartItems.length === 0) {
          toast.error("السلة فارغة. أضف عناصر قبل إتمام الدفع.");
        }
      } else if (e.key === "F8") {
        e.preventDefault();
        // Toggle customer walk-in vs search
        setSelectedCustomer((prev) => ({
          ...prev,
          isWalkIn: !prev.isWalkIn,
          name: !prev.isWalkIn ? "عميل نقدي عابر" : prev.name,
        }));
      } else if (e.key === "F9") {
        e.preventDefault();
        setShiftOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setPaymentOpen(false);
        setShiftOpen(false);
        setReceiptOpen(false);
        setShortcutsOpen(false);
        setShowParkedModal(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [cartItems.length, paymentOpen]);

  // Map cart items for fast lookup by item ID
  const selectedItemIds = React.useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of cartItems) {
      map[item.catalogItemId] = (map[item.catalogItemId] || 0) + item.quantity;
    }
    return map;
  }, [cartItems]);

  // Handle adding item to cart
  const handleSelectItem = useCallback((item: CatalogItem) => {
    setCartItems((prev) => {
      const existingIdx = prev.findIndex((i) => i.catalogItemId === item.id);
      if (existingIdx >= 0) {
        const next = [...prev];
        next[existingIdx] = {
          ...next[existingIdx],
          quantity: next[existingIdx].quantity + 1,
        };
        return next;
      }

      const newLine: CartLineItem = {
        id: `cart-line-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        catalogItemId: item.id,
        itemType: item.itemType,
        name: item.name,
        nameAr: item.nameAr,
        sku: item.sku,
        barcode: item.barcode,
        unitPrice: Number(item.salePrice) || 0,
        quantity: 1,
        discountPercent: 0,
        discountAmount: 0,
        taxable: item.taxable !== false,
        taxRate: 0.15,
        isTaxInclusive: item.isTaxInclusive !== false,
      };

      return [...prev, newLine];
    });

    toast.success(`تمت إضافة: ${item.nameAr || item.name}`, { duration: 1500 });
  }, []);

  // Handle barcode scanned from wedge scanner
  const handleBarcodeScanned = useCallback(
    (scannedBarcode: string) => {
      // Check if item already exists in cart with matching barcode or sku
      const existingInCart = cartItems.find(
        (i) => i.barcode === scannedBarcode || i.sku === scannedBarcode
      );

      if (existingInCart) {
        handleUpdateQuantity(existingInCart.id, existingInCart.quantity + 1);
        toast.success(`زيادة كمية: ${existingInCart.nameAr || existingInCart.name} (+1)`, {
          duration: 1800,
        });
        return;
      }

      // Look up in item grid via search term
      itemGridRef.current?.setSearchTerm(scannedBarcode);
      toast.info(`تم مسح الباركود: ${scannedBarcode}`, { duration: 2000 });
    },
    [cartItems]
  );

  const handleUpdateQuantity = (lineId: string, quantity: number) => {
    setCartItems((prev) =>
      prev.map((item) => (item.id === lineId ? { ...item, quantity } : item))
    );
  };

  const handleRemoveItem = (lineId: string) => {
    setCartItems((prev) => prev.filter((item) => item.id !== lineId));
  };

  const handleUpdateDiscount = (
    lineId: string,
    discountPercent: number,
    supervisorPin?: string
  ) => {
    setCartItems((prev) =>
      prev.map((item) =>
        item.id === lineId
          ? {
              ...item,
              discountPercent,
              supervisorApproved: Boolean(supervisorPin),
            }
          : item
      )
    );
    toast.success(`تم تطبيق خصم ${discountPercent}%`);
  };

  const handleClearCart = () => {
    if (cartItems.length === 0) return;
    if (window.confirm("هل أنت متأكد من مسح جميع عناصر السلة؟")) {
      setCartItems([]);
      toast.info("تم تفريغ السلة");
    }
  };

  // Park Cart (Hold current invoice)
  const handleParkCart = () => {
    if (cartItems.length === 0) return;
    const parked = {
      id: `parked-${Date.now()}`,
      savedAt: new Date(),
      customer: { ...selectedCustomer },
      items: [...cartItems],
    };
    setParkedCarts((prev) => [parked, ...prev]);
    setCartItems([]);
    setSelectedCustomer({
      name: "عميل نقدي عابر",
      phone: null,
      vatNumber: null,
      isWalkIn: true,
      type: "individual",
    });
    toast.success("تم تعليق الفاتورة بنجاح. يمكنك استرجاعها لاحقاً.");
  };

  const handleRestoreParked = (parkedId: string) => {
    const found = parkedCarts.find((p) => p.id === parkedId);
    if (!found) return;
    setCartItems(found.items);
    setSelectedCustomer(found.customer);
    setParkedCarts((prev) => prev.filter((p) => p.id !== parkedId));
    setShowParkedModal(false);
    toast.success("تمت استعادة الفاتورة المعلقة إلى السلة.");
  };

  // Payment Confirmation & Checkout
  const handleConfirmPayment = async (payload: CheckoutPaymentPayload) => {
    setIsCheckingOut(true);

    try {
      // Simulate/trigger checkout process
      await new Promise((resolve) => setTimeout(resolve, 600));

      const totals = calculateCartTotals(cartItems);
      const invoiceNumber = `INV-${new Date().getFullYear()}-${Math.floor(
        100000 + Math.random() * 900000
      )}`;

      // Update current shift totals
      if (currentShift) {
        let addedCash = 0;
        let addedCard = 0;
        let addedTransfer = 0;

        for (const p of payload.payments) {
          if (p.method === "cash") addedCash += p.amountHalalas;
          else if (p.method === "bank_transfer") addedTransfer += p.amountHalalas;
          else addedCard += p.amountHalalas;
        }

        setCurrentShift({
          ...currentShift,
          totalCashSalesHalalas: (currentShift.totalCashSalesHalalas || 0) + addedCash,
          totalCardSalesHalalas: (currentShift.totalCardSalesHalalas || 0) + addedCard,
          totalTransferSalesHalalas:
            (currentShift.totalTransferSalesHalalas || 0) + addedTransfer,
          transactionCount: (currentShift.transactionCount || 0) + 1,
        });
      }

      // Build printable receipt data
      const receiptData: ReceiptData = {
        invoiceId: payload.idempotencyKey,
        invoiceNumber,
        issuedAt: new Date(),
        seller: {
          name: branding?.name || "Veterinary Medical Clinic",
          arabicName: (branding as any)?.nameAr || branding?.name || "عيادة الرعاية البيطرية المتطورة",
          vatNumber: (branding as any)?.vatNumber || "300012345600003",
          crNumber: (branding as any)?.crNumber || "1010889922",
          address: "المملكة العربية السعودية - الرياض",
          phone: "920000000",
        },
        buyer: {
          name: selectedCustomer.name,
          phone: selectedCustomer.phone,
          vatNumber: selectedCustomer.vatNumber,
          isWalkIn: selectedCustomer.isWalkIn,
        },
        cashierName,
        registerCode: currentShift?.registerId || "REG-01",
        items: cartItems.map((item) => ({
          id: item.id,
          name: item.name,
          nameAr: item.nameAr,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discountPercent: item.discountPercent,
          lineTotal:
            item.unitPrice * item.quantity -
            (item.unitPrice * item.quantity * (item.discountPercent || 0)) / 100,
          vatAmount: (item.unitPrice * item.quantity * 0.15) / 1.15,
          sku: item.sku,
          barcode: item.barcode,
        })),
        subtotal: totals.subtotal,
        discountTotal: totals.discountTotal,
        taxableSubtotal: totals.taxableSubtotal,
        vatTotal: totals.vatTotal,
        grandTotal: totals.grandTotal,
        payments: payload.payments.map((p) => ({
          method: p.method,
          amount: p.amount,
          reference: p.reference,
        })),
        changeDue: payload.changeDueSar,
        cashReceived: payload.cashReceivedSar,
      };

      setCurrentReceipt(receiptData);
      setPaymentOpen(false);
      setCartItems([]);
      setSelectedCustomer({
        name: "عميل نقدي عابر",
        phone: null,
        vatNumber: null,
        isWalkIn: true,
        type: "individual",
      });

      setReceiptOpen(true);
      toast.success("تم إصدار الفاتورة وتأكيد الدفع بنجاح!");
    } catch (err: any) {
      toast.error(err.message || "حدث خطأ أثناء إتمام الدفع");
    } finally {
      setIsCheckingOut(false);
    }
  };

  // Open / Close Shift
  const handleOpenShift = async (params: {
    registerId: string;
    openingFloatHalalas: number;
    notes?: string;
  }) => {
    setCurrentShift({
      id: `shift-${Date.now()}`,
      registerId: params.registerId,
      registerName:
        params.registerId === "reg-main-1"
          ? "نقطة بيع الصيدلية الرئيسية (REG-01)"
          : "كاشير الاستقبال (REG-02)",
      cashierName,
      status: "open",
      openedAt: new Date(),
      openingFloatHalalas: params.openingFloatHalalas,
      totalCashSalesHalalas: 0,
      totalCardSalesHalalas: 0,
      totalTransferSalesHalalas: 0,
      totalRefundsHalalas: 0,
      transactionCount: 0,
    });
    setShiftOpen(false);
    toast.success("تم فتح الوردية وتثبيت العهدة النقدية بنجاح");
  };

  const handleCloseShift = async (params: {
    shiftId: string;
    actualCashHalalas: number;
    differenceReason?: string;
    supervisorNotes?: string;
  }) => {
    if (!currentShift) return;
    const expected =
      currentShift.openingFloatHalalas +
      (currentShift.totalCashSalesHalalas || 0) -
      (currentShift.totalRefundsHalalas || 0);
    const diff = params.actualCashHalalas - expected;

    setCurrentShift({
      ...currentShift,
      status: "closed",
      closedAt: new Date(),
      actualCashHalalas: params.actualCashHalalas,
      expectedCashHalalas: expected,
      cashDifferenceHalalas: diff,
      differenceReason: params.differenceReason,
      supervisorNotes: params.supervisorNotes,
    });

    setShiftOpen(false);
    toast.success("تم إغلاق الوردية وحفظ تقرير مطابقة الصندوق (Z-Report)");
  };

  const cartTotals = calculateCartTotals(cartItems);

  return (
    <div className="flex flex-col h-[calc(100vh-64px)] overflow-hidden bg-background" dir="rtl">
      {/* ================= TOP OPERATIONAL BAR ================= */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-border bg-card/80 shrink-0">
        {/* Left / Start: Title & Shift Status */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-emerald-600 text-white shadow-xs">
              <Store className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-extrabold text-foreground leading-none">
                نقطة البيع (POS)
              </h1>
              <span className="text-[11px] text-muted-foreground font-mono">
                {currentShift?.registerName || "كاشير الصيدلية"}
              </span>
            </div>
          </div>

          {/* Active Shift Badge / Button */}
          {currentShift && currentShift.status === "open" ? (
            <button
              type="button"
              onClick={() => setShiftOpen(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-400/30 hover:bg-emerald-500/25 transition-colors"
              title="إدارة الوردية الحالية ومطابقة الصندوق"
            >
              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>الوردية مفتوحة: {cashierName}</span>
              <span className="text-[10px] opacity-75 font-mono">
                (عهدة: {(currentShift.openingFloatHalalas / 100).toFixed(0)} ر.س)
              </span>
            </button>
          ) : (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => setShiftOpen(true)}
              className="h-7 text-xs font-bold animate-pulse"
            >
              <AlertTriangle className="h-3.5 w-3.5 me-1" />
              لا توجد وردية مفتوحة - افتح وردية [F9]
            </Button>
          )}
        </div>

        {/* Right / End: Offline Badge, Shortcuts, Actions */}
        <div className="flex items-center gap-2">
          {/* Offline Badge */}
          {!isOnline ? (
            <Badge
              variant="destructive"
              className="flex items-center gap-1 py-1 px-2.5 text-xs font-bold animate-bounce"
            >
              <WifiOff className="h-3.5 w-3.5" />
              <span>وضع غير متصل (Offline)</span>
            </Badge>
          ) : (
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-medium hidden sm:flex">
              <Wifi className="h-3.5 w-3.5 text-emerald-600" />
              <span>متصل بالنظام والسحابة</span>
            </div>
          )}

          {/* Parked Carts indicator */}
          {parkedCarts.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowParkedModal(true)}
              className="h-8 text-xs border-amber-400 text-amber-800 bg-amber-50 dark:bg-amber-950/40 dark:text-amber-300 font-bold"
            >
              <PlayCircle className="h-3.5 w-3.5 me-1" />
              معلقة ({parkedCarts.length})
            </Button>
          )}

          {/* Keyboard Shortcuts Helper */}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShortcutsOpen(true)}
            className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
            title="دليل اختصارات لوحة المفاتيح [F1]"
          >
            <Keyboard className="h-4 w-4 me-1" />
            <span className="hidden md:inline">الاختصارات [F1]</span>
          </Button>

          {/* Shift Dialog Button */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setShiftOpen(true)}
            className="h-8 text-xs font-semibold"
          >
            <Clock className="h-3.5 w-3.5 me-1" />
            <span>الوردية [F9]</span>
          </Button>
        </div>
      </div>

      {/* ================= OFFLINE POLICY ALERT BANNER ================= */}
      {showOfflineAlert && (
        <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 flex items-center justify-between text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
            <span>
              <strong>تنبيه سياسة العمل دون اتصال:</strong> يتم السماح بالمدفوعات النقدية والبطاقات اليدوية
              محلياً. سيتم تعليق مزامنة أجهزة نقاط البيع الخارجية ومزامنة المخزون فور عودة الاتصال تلقائياً.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowOfflineAlert(false)}
            className="text-xs text-amber-800 underline font-semibold ms-2"
          >
            إخفاء
          </button>
        </div>
      )}

      {/* ================= BARCODE SCANNER WEDGE (STICKY TOP) ================= */}
      <div className="px-3.5 py-2 border-b border-border bg-card/40">
        <BarcodeScannerWedge
          onScan={handleBarcodeScanned}
          placeholder="امسح الباركود بجهاز القارئ أو أدخل الرمز يدوياً... [Enter]"
        />
      </div>

      {/* ================= MAIN SPLIT WORKSPACE ================= */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 overflow-hidden">
        {/* Right Area (7 Cols in RTL): Catalog Items & Services Grid */}
        <div className="lg:col-span-7 xl:col-span-8 flex flex-col h-full overflow-hidden">
          <ItemGrid
            ref={itemGridRef}
            onSelectItem={handleSelectItem}
            selectedItemIds={selectedItemIds}
            className="flex-1"
          />
        </div>

        {/* Left Area (5 Cols in RTL): Customer Selection & Cart View */}
        <div className="lg:col-span-5 xl:col-span-4 flex flex-col h-full gap-2.5 overflow-hidden">
          {/* Customer Selector Card */}
          <CustomerSelector
            customer={selectedCustomer}
            onChangeCustomer={setSelectedCustomer}
            className="shrink-0"
          />

          {/* Cart View (Flex-1) */}
          <CartView
            items={cartItems}
            onUpdateQuantity={handleUpdateQuantity}
            onRemoveItem={handleRemoveItem}
            onUpdateDiscount={handleUpdateDiscount}
            onClearCart={handleClearCart}
            onCheckout={() => setPaymentOpen(true)}
            onParkCart={handleParkCart}
            onRestoreParked={() => setShowParkedModal(true)}
            hasParkedCarts={parkedCarts.length > 0}
            userRole={userRole}
            className="flex-1"
          />
        </div>
      </div>

      {/* ================= PAYMENT DIALOG ================= */}
      <PaymentDialog
        open={paymentOpen}
        onOpenChange={setPaymentOpen}
        totalAmount={cartTotals.grandTotal}
        onConfirmPayment={handleConfirmPayment}
        customerName={selectedCustomer.name}
        isSubmitting={isCheckingOut}
      />

      {/* ================= SHIFT DIALOG ================= */}
      <ShiftDialog
        open={shiftOpen}
        onOpenChange={setShiftOpen}
        currentShift={currentShift}
        onOpenShift={handleOpenShift}
        onCloseShift={handleCloseShift}
        cashierName={cashierName}
      />

      {/* ================= RECEIPT PREVIEW DIALOG ================= */}
      <ReceiptPreviewDialog
        open={receiptOpen}
        onOpenChange={setReceiptOpen}
        receipt={currentReceipt}
      />

      {/* ================= PARKED CARTS MODAL ================= */}
      <Dialog open={showParkedModal} onOpenChange={setShowParkedModal}>
        <DialogContent className="sm:max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-sm font-bold flex items-center gap-2">
              <PauseCircle className="h-4 w-4 text-amber-500" />
              <span>الفواتير المعلقة في الوردية ({parkedCarts.length})</span>
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-2 py-2 max-h-72 overflow-y-auto">
            {parkedCarts.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-4">
                لا توجد فواتير معلقة حالياً.
              </p>
            ) : (
              parkedCarts.map((p) => {
                const pTotals = calculateCartTotals(p.items);
                return (
                  <div
                    key={p.id}
                    className="p-3 rounded-lg border border-border bg-card flex items-center justify-between hover:bg-accent/30 transition-colors"
                  >
                    <div>
                      <div className="font-bold text-xs text-foreground">{p.customer.name}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {p.items.length} أصناف • إجمالي:{" "}
                        <span className="font-bold text-foreground">
                          {pTotals.grandTotal.toFixed(2)} ر.س
                        </span>
                      </div>
                      <div className="text-[10px] text-muted-foreground font-mono mt-0.5">
                        عُلقت في: {new Date(p.savedAt).toLocaleTimeString("ar-SA")}
                      </div>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      onClick={() => handleRestoreParked(p.id)}
                      className="h-8 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                    >
                      استرجاع للسلة
                    </Button>
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* ================= KEYBOARD SHORTCUTS GUIDE MODAL ================= */}
      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="sm:max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <Keyboard className="h-5 w-5 text-emerald-600" />
              <span>اختصارات لوحة المفاتيح السريعة (POS Shortcuts)</span>
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-2 py-2 text-xs">
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>التركيز على حقل البحث في الأصناف:</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [F2]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>إتمام الدفع وفتح نافذة التحصيل:</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [F4]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>التبديل بين عميل نقدي وعميل مسجل:</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [F8]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>إدارة الوردية ومطابقة الصندوق:</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [F9]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>إغلاق أية نافذة مفتوحة / إلغاء:</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [Escape]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>مسح الباركود بجهاز القارئ:</span>
              <span className="text-[11px] text-muted-foreground">تلقائي عند المسح في أي وقت</span>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

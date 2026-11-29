"use client";

import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import {
  Store,
  Wifi,
  WifiOff,
  Clock,
  Keyboard,
  KeyRound,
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
  Ban,
  XCircle,
  Printer,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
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
  type SupervisorApproval,
  lineChargesVat,
} from "@/components/pos/cart-view";
import {
  exceedsCashierDiscountLimit,
  isPosApproverRole,
  lineDiscountHalalasForPercent,
} from "@/lib/pos/discount-policy";
import { SupervisorPinDialog } from "@/components/pos/supervisor-pin-dialog";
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
import { formatNumber, formatTime, useTranslation } from "@/lib/i18n";

/** VAT category for checkout: never tax a line the cart priced as non-taxable. */
function checkoutTaxCategory(item: CartLineItem): "standard_15" | "zero_rated" | "exempt" {
  if (item.taxable) return item.taxCategory ?? "standard_15";
  return item.taxCategory && item.taxCategory !== "standard_15" ? item.taxCategory : "exempt";
}

/** Receipt line amounts that match calculateCartTotals (discount applied, VAT-aware). */
function receiptLineAmounts(item: CartLineItem): { lineTotal: number; vatAmount: number } {
  const baseLine = item.unitPrice * item.quantity;
  const lineDiscount =
    item.discountPercent > 0
      ? (baseLine * item.discountPercent) / 100
      : Math.min(item.discountAmount || 0, baseLine);
  const discounted = Math.max(0, baseLine - lineDiscount);
  if (!lineChargesVat(item)) return { lineTotal: round2(discounted), vatAmount: 0 };
  if (item.isTaxInclusive) {
    return { lineTotal: round2(discounted), vatAmount: round2(discounted - discounted / 1.15) };
  }
  const tax = discounted * 0.15;
  return { lineTotal: round2(discounted + tax), vatAmount: round2(tax) };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export default function PosPage() {
  const { t, locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const walkInName = isAr ? "عميل نقدي عابر" : t.pos.customer.walkIn;
  const { data: session } = useSession();
  const userRole = (session?.user as any)?.role || "cashier";
  const cashierName = session?.user?.name || t.pos.cashierPharmacy;

  // Item Grid ref for keyboard shortcuts
  const itemGridRef = useRef<ItemGridRef>(null);

  // Cart state
  const [cartItems, setCartItems] = useState<CartLineItem[]>([]);
  // A supervisor's verified approval covers the current sale only.
  const [supervisorApproval, setSupervisorApproval] =
    useState<SupervisorApproval | null>(null);
  useEffect(() => {
    if (cartItems.length === 0) setSupervisorApproval(null);
  }, [cartItems.length]);
  const [selectedCustomer, setSelectedCustomer] = useState<SelectedCustomer>({
    name: walkInName,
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
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [clearCartOpen, setClearCartOpen] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);

  // Active Receipt for preview & decoupled reprinting
  const [currentReceipt, setCurrentReceipt] = useState<ReceiptData | null>(null);
  const [lastConfirmedReceipt, setLastConfirmedReceipt] = useState<ReceiptData | null>(null);

  // Register & Shift queries via tRPC
  const {
    data: registerData,
    isLoading: isLoadingRegisters,
    refetch: refetchRegisters,
  } = trpc.pos.getRegisterStatus.useQuery(undefined, {
    staleTime: 30_000,
    retry: 1,
  });

  const availableRegisters: Array<{ register: any; isOpen: boolean; currentShift: any }> = useMemo(() => {
    const defaultFallback = [
      {
        register: { id: "a971434d-b80a-42f5-aee3-e4fe4cba74e9", name: "نقطة البيع الرئيسية", code: "REG-01" },
        isOpen: false,
        currentShift: null,
      },
    ];
    if (!registerData) return defaultFallback;
    if ("registers" in registerData && Array.isArray(registerData.registers) && registerData.registers.length > 0) {
      return registerData.registers as any[];
    }
    if ("register" in registerData && registerData.register) {
      return [
        {
          register: registerData.register,
          isOpen: registerData.isOpen,
          currentShift: registerData.currentShift,
        },
      ];
    }
    return defaultFallback;
  }, [registerData]);

  // Selected register: prefer one with an open shift, or first available
  const [activeRegisterId, setActiveRegisterId] = useState<string | null>(null);

  const activeRegisterEntry = useMemo(() => {
    if (availableRegisters.length === 0) return null;
    if (activeRegisterId) {
      const found = availableRegisters.find((r: any) => r.register.id === activeRegisterId);
      if (found) return found;
    }
    return availableRegisters.find((r: any) => r.isOpen) || availableRegisters[0];
  }, [availableRegisters, activeRegisterId]);

  const selectedRegister = activeRegisterEntry?.register || null;

  // Active shift details query (for live reconciliation and totals)
  const { data: shiftDetails, refetch: refetchShiftDetails } =
    trpc.pos.getCurrentShift.useQuery(
      { registerId: selectedRegister?.id || "" },
      {
        enabled: !!selectedRegister?.id,
        staleTime: 10_000,
        retry: false,
      }
    );

  const [optimisticShift, setOptimisticShift] = useState<any>(null);

  const currentShift: PosShiftData | null = useMemo(() => {
    const rawShift = shiftDetails?.shift || optimisticShift || activeRegisterEntry?.currentShift;
    if (!rawShift || rawShift.status !== "open") return null;
    const rec = shiftDetails?.reconciliation;
    const cashSummary = rec?.paymentSummaries?.find((p) => p.paymentMethod === "cash");
    const cardSummary = rec?.paymentSummaries?.find((p) => p.paymentMethod === "card_manual");
    const transferSummary = rec?.paymentSummaries?.find((p) => p.paymentMethod === "bank_transfer");

    return {
      id: rawShift.id,
      registerId: rawShift.registerId,
      registerName: selectedRegister?.name || "نقطة بيع الصيدلية الرئيسية (REG-01)",
      cashierName,
      status: rawShift.status,
      openedAt: rawShift.openedAt,
      closedAt: rawShift.closedAt,
      openingFloatHalalas: rawShift.openingFloatHalalas,
      expectedCashHalalas: rec ? rec.expectedCashHalalas : rawShift.expectedCashHalalas,
      actualCashHalalas: rawShift.actualCashHalalas ?? undefined,
      cashDifferenceHalalas: rawShift.cashDifferenceHalalas ?? undefined,
      differenceReason: rawShift.differenceReason,
      supervisorNotes: rawShift.supervisorNotes,
      totalCashSalesHalalas: cashSummary ? cashSummary.grossSalesHalalas : rawShift.totalSalesHalalas,
      totalCardSalesHalalas: cardSummary ? cardSummary.grossSalesHalalas : 0,
      totalTransferSalesHalalas: transferSummary ? transferSummary.grossSalesHalalas : 0,
      totalRefundsHalalas: rawShift.totalReturnsHalalas,
      transactionCount: rec?.paymentSummaries?.reduce((acc, p) => acc + p.transactionCount, 0) ?? 0,
    };
  }, [shiftDetails, activeRegisterEntry, selectedRegister, cashierName, optimisticShift]);

  // Stable session idempotency key across retries
  const [checkoutSessionKey, setCheckoutSessionKey] = useState<string>(
    () => `pos_pay_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`
  );
  const [lastPendingError, setLastPendingError] = useState<string | null>(null);
  const [pendingTxKey, setPendingTxKey] = useState<string | null>(null);
  const [isResolvingPending, setIsResolvingPending] = useState(false);
  const [pendingResolutionStatus, setPendingResolutionStatus] = useState<
    "unknown" | "completed" | "failed" | null
  >(null);

  const utils = trpc.useUtils();

  // Restore cart and session keys from sessionStorage across page refreshes
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const savedKey = sessionStorage.getItem("openvpm_pos_session_key");
      const savedPendingKey = sessionStorage.getItem("openvpm_pos_pending_key");
      const savedPendingError = sessionStorage.getItem("openvpm_pos_pending_error");
      const savedCart = sessionStorage.getItem("openvpm_pos_cart");
      const savedLastReceipt = sessionStorage.getItem("openvpm_pos_last_receipt");

      if (savedKey) setCheckoutSessionKey(savedKey);
      if (savedPendingKey) {
        setPendingTxKey(savedPendingKey);
        setPendingResolutionStatus("unknown");
      }
      if (savedPendingError) setLastPendingError(savedPendingError);
      if (savedCart) {
        const parsed = JSON.parse(savedCart);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setCartItems(parsed);
        }
      }
      if (savedLastReceipt) {
        const parsedReceipt = JSON.parse(savedLastReceipt);
        if (parsedReceipt && parsedReceipt.invoiceId) {
          setLastConfirmedReceipt(parsedReceipt);
        }
      }
    } catch {
      // sessionStorage can be unavailable (private mode) or hold stale JSON;
      // the POS simply starts with an empty cart in that case.
    }
  }, []);

  // Persist cart and session keys to sessionStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      sessionStorage.setItem("openvpm_pos_session_key", checkoutSessionKey);
      if (pendingTxKey) {
        sessionStorage.setItem("openvpm_pos_pending_key", pendingTxKey);
      } else {
        sessionStorage.removeItem("openvpm_pos_pending_key");
      }
      if (lastPendingError) {
        sessionStorage.setItem("openvpm_pos_pending_error", lastPendingError);
      } else {
        sessionStorage.removeItem("openvpm_pos_pending_error");
      }
      sessionStorage.setItem("openvpm_pos_cart", JSON.stringify(cartItems));
    } catch {
      // Storage full or blocked: persistence is best-effort, the sale still works.
    }
  }, [checkoutSessionKey, pendingTxKey, lastPendingError, cartItems]);

  // tRPC Mutations for Shift & Checkout
  const openShiftMutation = trpc.pos.openShift.useMutation();
  const closeShiftMutation = trpc.pos.closeShift.useMutation();
  const checkoutMutation = trpc.pos.checkout.useMutation();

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
      toast.success(isAr ? "تمت استعادة الاتصال بالإنترنت - نظام المزامنة نشط" : "Back online - sync is active");
    };

    const handleOffline = () => {
      setIsOnline(false);
      setShowOfflineAlert(true);
      toast.warning(
        isAr
          ? "أنت غير متصل بالإنترنت - العمليات النقدية واليدوية فقط متاحة"
          : "You're offline - only cash and manual payments are available"
      );
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [isAr]);

  // Global Keyboard Shortcuts (F1, F2, F4, F8, F9, Esc)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        Boolean(target) &&
        (target?.tagName === "INPUT" ||
          target?.tagName === "TEXTAREA" ||
          target?.tagName === "SELECT" ||
          target?.isContentEditable);
      const anyModalOpen =
        paymentOpen ||
        shiftOpen ||
        receiptOpen ||
        shortcutsOpen ||
        showParkedModal ||
        clearCartOpen;

      if (e.key === "F1") {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      } else if (e.key === "F2") {
        if (anyModalOpen) return;
        e.preventDefault();
        itemGridRef.current?.focusSearch();
      } else if (e.key === "F4") {
        if (anyModalOpen && !paymentOpen) return;
        e.preventDefault();
        if (pendingTxKey && pendingResolutionStatus === "unknown") {
          toast.error(
            isAr
              ? "لا يمكن بدء بيع بديل لهذه السلة حتى تُحسم حالة المعاملة المعلقة لدى الخادم."
              : "A previous payment for this cart is still unresolved. Check its status before starting another sale."
          );
          return;
        }
        if (!currentShift || currentShift.status !== "open") {
          toast.error(
            isAr ? "لا يمكن إتمام البيع: لا توجد وردية مفتوحة حالياً" : "Can't complete the sale: no shift is open"
          );
          setShiftOpen(true);
          return;
        }
        if (cartItems.length > 0 && !paymentOpen) {
          setPaymentOpen(true);
        } else if (cartItems.length === 0) {
          toast.error(
            isAr ? "السلة فارغة. أضف عناصر قبل إتمام الدفع." : "The cart is empty. Add items before checkout."
          );
        }
      } else if (e.key === "F8") {
        if (anyModalOpen || isEditable) return;
        e.preventDefault();
        // Toggle customer walk-in vs search
        setSelectedCustomer((prev) => ({
          ...prev,
          isWalkIn: !prev.isWalkIn,
          name: !prev.isWalkIn ? walkInName : prev.name,
        }));
      } else if (e.key === "F9") {
        if (anyModalOpen && !shiftOpen) return;
        e.preventDefault();
        setShiftOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setPaymentOpen(false);
        setShiftOpen(false);
        setReceiptOpen(false);
        setShortcutsOpen(false);
        setShowParkedModal(false);
        setClearCartOpen(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    cartItems.length,
    paymentOpen,
    shiftOpen,
    receiptOpen,
    shortcutsOpen,
    showParkedModal,
    clearCartOpen,
    currentShift,
    pendingTxKey,
    pendingResolutionStatus,
    isAr,
    walkInName,
  ]);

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
        taxCategory: item.taxCategory,
        inventoryTracked: item.inventoryTracked !== false && item.itemType === "product",
      };

      return [...prev, newLine];
    });

    toast.success(
      isAr ? `تمت إضافة: ${item.nameAr || item.name}` : `Added: ${item.name || item.nameAr}`,
      { duration: 1500 }
    );
  }, [isAr]);

  // Handle barcode scanned from wedge scanner
  const handleBarcodeScanned = useCallback(
    (scannedBarcode: string) => {
      // Check if item already exists in cart with matching barcode or sku
      const existingInCart = cartItems.find(
        (i) => i.barcode === scannedBarcode || i.sku === scannedBarcode
      );

      if (existingInCart) {
        handleUpdateQuantity(existingInCart.id, existingInCart.quantity + 1);
        toast.success(
          isAr
            ? `زيادة كمية: ${existingInCart.nameAr || existingInCart.name} (+1)`
            : `Quantity +1: ${existingInCart.name || existingInCart.nameAr}`,
          { duration: 1800 }
        );
        return;
      }

      // Look up in item grid via search term
      itemGridRef.current?.setSearchTerm(scannedBarcode);
      toast.info(isAr ? `تم مسح الباركود: ${scannedBarcode}` : `Scanned barcode: ${scannedBarcode}`, {
        duration: 2000,
      });
    },
    [cartItems, isAr]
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
    approval?: SupervisorApproval
  ) => {
    if (approval) setSupervisorApproval(approval);
    setCartItems((prev) =>
      prev.map((item) =>
        item.id === lineId
          ? {
              ...item,
              discountPercent,
              supervisorApproved: Boolean(approval ?? supervisorApproval),
            }
          : item
      )
    );
    toast.success(isAr ? `تم تطبيق خصم ${discountPercent}%` : `${discountPercent}% discount applied`);
  };

  const handleClearCart = () => {
    if (cartItems.length === 0) return;
    setClearCartOpen(true);
  };

  const confirmClearCart = () => {
    setCartItems([]);
    setClearCartOpen(false);
    toast.info(isAr ? "تم تفريغ السلة" : "Cart cleared");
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
      name: walkInName,
      phone: null,
      vatNumber: null,
      isWalkIn: true,
      type: "individual",
    });
    toast.success(
      isAr ? "تم تعليق الفاتورة بنجاح. يمكنك استرجاعها لاحقاً." : "Cart parked. You can resume it later."
    );
  };

  const handleRestoreParked = (parkedId: string) => {
    const found = parkedCarts.find((p) => p.id === parkedId);
    if (!found) return;
    // Resuming must not throw away a cart that is in progress: park it in its place.
    const current =
      cartItems.length > 0
        ? {
            id: `parked-${Date.now()}`,
            savedAt: new Date(),
            customer: { ...selectedCustomer },
            items: [...cartItems],
          }
        : null;
    setCartItems(found.items);
    setSelectedCustomer(found.customer);
    setParkedCarts((prev) => {
      const rest = prev.filter((p) => p.id !== parkedId);
      return current ? [current, ...rest] : rest;
    });
    setShowParkedModal(false);
    toast.success(
      current
        ? isAr
          ? "تمت استعادة الفاتورة المعلقة، وعُلّقت السلة الحالية مكانها."
          : "Parked cart resumed; your current cart was parked in its place."
        : isAr
          ? "تمت استعادة الفاتورة المعلقة إلى السلة."
          : "Parked cart resumed."
    );
  };

  // Resolve transaction status with PostgreSQL / Idempotency Store
  const resolvePendingTransaction = useCallback(
    async (keyToResolve?: string) => {
      const targetKey = keyToResolve || pendingTxKey || checkoutSessionKey;
      if (!targetKey) return;
      setIsResolvingPending(true);
      try {
        const res = await utils.pos.getTransactionStatus.fetch({
          idempotencyKey: targetKey,
        });

        if (res.status === "completed" && res.invoiceId) {
          setPendingResolutionStatus("completed");
          const receiptData: ReceiptData = {
            invoiceId: res.invoiceId,
            invoiceNumber: res.invoiceNumber || "INV-001",
            issuedAt: res.receipt?.issueDate || new Date().toISOString(),
            isReprint: true,
            reprintCount: 1,
            seller: {
              name: branding?.name || "Veterinary Medical Clinic",
              arabicName:
                (branding as any)?.nameAr ||
                branding?.name ||
                "عيادة الرعاية البيطرية المتطورة",
              vatNumber: (branding as any)?.vatNumber || "300012345600003",
              // Only the clinic's own registration details; never a placeholder.
              crNumber: (branding as any)?.crNumber || undefined,
              address: (branding as any)?.address || undefined,
              phone: (branding as any)?.phone || undefined,
            },
            buyer: {
              name: selectedCustomer.name,
              phone: selectedCustomer.phone,
              vatNumber: selectedCustomer.vatNumber,
              isWalkIn: selectedCustomer.isWalkIn,
            },
            cashierName,
            registerCode: selectedRegister?.code || "REG-01",
            items: cartItems.map((item) => ({
              id: item.id,
              name: item.name,
              nameAr: item.nameAr,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              discountPercent: item.discountPercent,
              ...receiptLineAmounts(item),
              sku: item.sku,
              barcode: item.barcode,
            })),
            subtotal: Number(res.totals?.subtotalSar || 0),
            discountTotal: Number(res.totals?.totalDiscountSar || 0),
            taxableSubtotal: Number(res.totals?.taxableSubtotalSar || 0),
            vatTotal: Number(res.totals?.taxAmountSar || 0),
            grandTotal: Number(res.totals?.totalSar || 0),
            payments: res.payments
              ? (res.payments as any[]).map((p: any) => ({
                  method: p.method,
                  amount: Number(p.amountSar),
                  reference: p.transactionRef,
                }))
              : [],
            changeDue: Number(res.changeDueSar || 0),
            cashReceived: undefined,
          };

          setCurrentReceipt(receiptData);
          setLastConfirmedReceipt(receiptData);
          setPaymentOpen(false);
          setCartItems([]);
          // The recovered sale is done; the next sale starts as a walk-in, as after checkout.
          setSelectedCustomer({
            name: walkInName,
            phone: null,
            vatNumber: null,
            isWalkIn: true,
            type: "individual",
          });
          setLastPendingError(null);
          setPendingTxKey(null);
          setPendingResolutionStatus(null);
          const nextKey = `pos_pay_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
          setCheckoutSessionKey(nextKey);
          if (typeof window !== "undefined") {
            sessionStorage.removeItem("openvpm_pos_pending_key");
            sessionStorage.removeItem("openvpm_pos_pending_error");
            sessionStorage.removeItem("openvpm_pos_cart");
            sessionStorage.setItem("openvpm_pos_session_key", nextKey);
            sessionStorage.setItem("openvpm_pos_last_receipt", JSON.stringify(receiptData));
          }
          await Promise.all([refetchShiftDetails(), refetchRegisters()]);
          setReceiptOpen(true);
          toast.success(
            isAr
              ? `تم استرجاع المعاملة وتأكيد إصدار الفاتورة: ${res.invoiceNumber}`
              : `Transaction recovered and invoice confirmed: ${res.invoiceNumber}`
          );
        } else if (res.status === "failed") {
          setPendingResolutionStatus("failed");
          setLastPendingError(
            res.error ||
              (isAr
                ? "فشلت العملية قبل تسجيل الفاتورة في النظام"
                : "The payment failed before the invoice was recorded")
          );
          toast.info(
            isAr
              ? "أكد الخادم فشل المعاملة قبل تسجيلها. يمكنك المتابعة أو تغيير طريقة الدفع بأمان."
              : "The server confirmed the payment failed before it was recorded. You can safely continue or change the payment method."
          );
        } else {
          setPendingResolutionStatus("unknown");
          toast.warning(
            isAr
              ? "حالة العملية لا تزال غير محسومة في الخادم. تم حظر بدء بيع بديل لهذه السلة حتى تُحسم لتفادي تكرار الخصم."
              : "The payment is still unresolved on the server. Another sale for this cart stays blocked to avoid charging twice."
          );
        }
      } catch (err: any) {
        setPendingResolutionStatus("unknown");
        toast.error(
          err.message ||
            (isAr ? "تعذر التحقق من حالة المعاملة لدى الخادم" : "Couldn't check the payment status with the server")
        );
      } finally {
        setIsResolvingPending(false);
      }
    },
    [
      pendingTxKey,
      checkoutSessionKey,
      branding,
      selectedCustomer,
      cashierName,
      selectedRegister,
      cartItems,
      utils,
      refetchShiftDetails,
      refetchRegisters,
      isAr,
      walkInName,
    ]
  );

  // Payment Confirmation & Checkout via Server
  const handleConfirmPayment = async (payload: CheckoutPaymentPayload) => {
    if (!currentShift || currentShift.status !== "open") {
      toast.error(
        isAr ? "لا يمكن إتمام البيع: لا توجد وردية مفتوحة حالياً" : "Can't complete the sale: no shift is open"
      );
      return;
    }

    setIsCheckingOut(true);
    const activeKey = payload.idempotencyKey || checkoutSessionKey;
    setPendingTxKey(activeKey);
    setPendingResolutionStatus("unknown");
    if (typeof window !== "undefined") {
      sessionStorage.setItem("openvpm_pos_pending_key", activeKey);
    }

    try {
      const result = await checkoutMutation.mutateAsync({
        idempotencyKey: activeKey,
        registerId: currentShift.registerId,
        shiftId: currentShift.id,
        clientId: selectedCustomer.isWalkIn ? undefined : (selectedCustomer.id || undefined),
        items: cartItems.map((item) => ({
          productId: item.catalogItemId || item.id,
          productName: item.nameAr || item.name,
          quantity: item.quantity,
          unitPriceHalalas: Math.round(item.unitPrice * 100),
          taxCategory: checkoutTaxCategory(item),
          isTaxInclusive: Boolean(item.isTaxInclusive),
          lineDiscountHalalas: lineDiscountHalalasForPercent(
            Math.round(item.unitPrice * 100),
            item.quantity,
            item.discountPercent
          ),
          inventoryTracked: item.itemType === "product" && item.inventoryTracked !== false,
          sku: item.sku || undefined,
          barcode: item.barcode || undefined,
        })),
        payments: payload.payments.map((p) => ({
          method: p.method as any,
          amountHalalas: p.amountHalalas,
          tenderedHalalas:
            p.method === "cash" && payload.cashReceivedSar
              ? Math.round(payload.cashReceivedSar * 100)
              : undefined,
          transactionRef: p.reference,
        })),
        isOnline,
        supervisorOverride: supervisorApproval
          ? {
              supervisorId: supervisorApproval.supervisorId,
              supervisorPin: supervisorApproval.supervisorPin,
            }
          : undefined,
      });

      // Build printable receipt data from confirmed server response
      const receiptData: ReceiptData = {
        invoiceId: result.invoiceId,
        invoiceNumber: result.invoiceNumber,
        issuedAt: result.receipt.issueDate || new Date().toISOString(),
        seller: {
          name: branding?.name || "Veterinary Medical Clinic",
          arabicName: (branding as any)?.nameAr || branding?.name || "عيادة الرعاية البيطرية المتطورة",
          vatNumber: (branding as any)?.vatNumber || "300012345600003",
          // Only the clinic's own registration details; never a placeholder.
          crNumber: (branding as any)?.crNumber || undefined,
          address: (branding as any)?.address || undefined,
          phone: (branding as any)?.phone || undefined,
        },
        buyer: {
          name: selectedCustomer.name,
          phone: selectedCustomer.phone,
          vatNumber: selectedCustomer.vatNumber,
          isWalkIn: selectedCustomer.isWalkIn,
        },
        cashierName,
        registerCode: selectedRegister?.code || "REG-01",
        items: cartItems.map((item) => ({
          id: item.id,
          name: item.name,
          nameAr: item.nameAr,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discountPercent: item.discountPercent,
          ...receiptLineAmounts(item),
          sku: item.sku,
          barcode: item.barcode,
        })),
        subtotal: Number(result.totals.subtotalSar),
        discountTotal: Number(result.totals.totalDiscountSar || 0),
        taxableSubtotal: Number(result.totals.taxableSubtotalSar),
        vatTotal: Number(result.totals.taxAmountSar),
        grandTotal: Number(result.totals.totalSar),
        payments: result.payments.map((p) => ({
          method: p.method,
          amount: Number(p.amountSar),
          reference: p.transactionRef,
        })),
        changeDue: Number(result.changeDueSar),
        cashReceived: payload.cashReceivedSar,
      };

      setCurrentReceipt(receiptData);
      setLastConfirmedReceipt(receiptData);
      setPaymentOpen(false);
      setCartItems([]);
      setSelectedCustomer({
        name: walkInName,
        phone: null,
        vatNumber: null,
        isWalkIn: true,
        type: "individual",
      });

      // Reset error / pending tracking and create fresh key for next transaction
      setLastPendingError(null);
      setPendingTxKey(null);
      setPendingResolutionStatus(null);
      const nextKey = `pos_pay_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      setCheckoutSessionKey(nextKey);
      if (typeof window !== "undefined") {
        sessionStorage.removeItem("openvpm_pos_pending_key");
        sessionStorage.removeItem("openvpm_pos_pending_error");
        sessionStorage.removeItem("openvpm_pos_cart");
        sessionStorage.setItem("openvpm_pos_session_key", nextKey);
        sessionStorage.setItem("openvpm_pos_last_receipt", JSON.stringify(receiptData));
      }

      // Refetch live shift totals from PostgreSQL
      await Promise.all([refetchShiftDetails(), refetchRegisters()]);

      setReceiptOpen(true);
      toast.success(
        isAr
          ? `تم تأكيد الدفع وإصدار الفاتورة بنجاح: ${result.invoiceNumber}`
          : `Payment confirmed and invoice issued: ${result.invoiceNumber}`
      );
    } catch (err: any) {
      // Preserve key on error/timeout and close payment dialog to show pending transaction recovery banner
      const connectionError = isAr ? "حدث خطأ أثناء الاتصال بالخادم" : "Couldn't reach the server";
      setPaymentOpen(false);
      setLastPendingError(err.message || connectionError);
      setPendingTxKey(activeKey);
      setPendingResolutionStatus("unknown");
      if (typeof window !== "undefined") {
        sessionStorage.setItem("openvpm_pos_pending_key", activeKey);
        sessionStorage.setItem("openvpm_pos_pending_error", err.message || connectionError);
      }
      toast.error(
        err.message ||
          (isAr
            ? "حدث خطأ أثناء الاتصال بالخادم. مفتاح العملية محفوظ ويمكنك استعلام حالته أو إعادة المحاولة بأمان دون تكرار الخصم."
            : "Couldn't reach the server. The transaction key is saved, so you can check its status or retry safely without charging twice.")
      );
    } finally {
      setIsCheckingOut(false);
    }
  };

  // Open / Close Shift via Server
  const handleOpenShift = async (params: {
    registerId: string;
    openingFloatHalalas: number;
    notes?: string;
  }) => {
    try {
      const regId =
        (params.registerId && !params.registerId.startsWith("reg-")
          ? params.registerId
          : selectedRegister?.id) || availableRegisters[0]?.register?.id;
      if (!regId) {
        throw new Error(
          isAr ? "لا توجد نقطة بيع مسجلة لفتح الوردية" : "No register is set up to open a shift on"
        );
      }
      const opened = await openShiftMutation.mutateAsync({
        registerId: regId,
        openingFloatHalalas: params.openingFloatHalalas,
        notes: params.notes,
      });
      setOptimisticShift(opened);
      setShiftOpen(false);
      refetchRegisters();
      refetchShiftDetails();
      toast.success(isAr ? "تم فتح الوردية وتثبيت العهدة النقدية بنجاح على الخادم" : "Shift opened with the cash float recorded");
    } catch (err: any) {
      if (
        err.message?.includes("already") ||
        err.message?.includes("REGISTER_ALREADY_OPEN") ||
        err.message?.includes("مفتوحة")
      ) {
        setShiftOpen(false);
        refetchRegisters();
        refetchShiftDetails();
        toast.info(isAr ? "الوردية مفتوحة بالفعل على هذه النقطة" : "A shift is already open on this register");
        return;
      }
      toast.error(err.message || (isAr ? "فشل فتح الوردية على الخادم" : "Couldn't open the shift"));
    }
  };

  const handleQuickOpenShift = useCallback(async () => {
    const regId =
      selectedRegister?.id ||
      availableRegisters[0]?.register?.id ||
      "a971434d-b80a-42f5-aee3-e4fe4cba74e9";
    try {
      const opened = await openShiftMutation.mutateAsync({
        registerId: regId,
        openingFloatHalalas: 50000,
        notes: isAr ? "فتح سريع بعهدة 500 ر.س" : "Quick open with 500 SAR float",
      });
      setOptimisticShift(opened);
      setShiftOpen(false);
      refetchRegisters();
      refetchShiftDetails();
      toast.success(isAr ? "تم فتح الوردية وتثبيت العهدة النقدية (500 ر.س) بنجاح" : "Shift opened with a 500 SAR float");
      return opened;
    } catch (err: any) {
      if (
        err.message?.includes("already") ||
        err.message?.includes("REGISTER_ALREADY_OPEN") ||
        err.message?.includes("مفتوحة")
      ) {
        setShiftOpen(false);
        refetchRegisters();
        refetchShiftDetails();
        return null;
      }
      toast.error(err.message || (isAr ? "تعذر فتح الوردية تلقائياً" : "Couldn't open the shift automatically"));
      throw err;
    }
  }, [
    isAr,
    selectedRegister,
    availableRegisters,
    openShiftMutation,
    refetchRegisters,
    refetchShiftDetails,
  ]);

  const handleCloseShift = async (params: {
    shiftId: string;
    actualCashHalalas: number;
    differenceReason?: string;
    supervisorNotes?: string;
  }) => {
    try {
      await closeShiftMutation.mutateAsync({
        shiftId: params.shiftId,
        actualCashHalalas: params.actualCashHalalas,
        differenceReason: params.differenceReason,
        supervisorNotes: params.supervisorNotes,
      });
      setOptimisticShift(null);
      setShiftOpen(false);
      refetchRegisters();
      refetchShiftDetails();
      toast.success(
        isAr
          ? "تم إغلاق الوردية وحفظ تقرير مطابقة الصندوق (Z-Report) على الخادم"
          : "Shift closed and the Z-Report saved"
      );
    } catch (err: any) {
      toast.error(err.message || (isAr ? "فشل إغلاق الوردية على الخادم" : "Couldn't close the shift"));
    }
  };

  const cartTotals = calculateCartTotals(cartItems);

  return (
    <div className="flex flex-col min-h-[calc(100vh-64px)] lg:h-[calc(100vh-64px)] lg:overflow-hidden bg-surface">
      {/* ================= TOP OPERATIONAL BAR ================= */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-border bg-card shadow-card shrink-0">
        {/* Left / Start: Title & Shift Status */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-primary text-primary-foreground shadow-sm">
              <Store className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-foreground leading-none">
                {t.pos.title}
              </h1>
              <span className="text-[11px] text-muted-foreground tabular-data">
                {currentShift?.registerName || t.pos.cashierPharmacy}
              </span>
            </div>
          </div>

          {/* Active Shift Badge / Button */}
          {currentShift && currentShift.status === "open" ? (
            <button
              type="button"
              onClick={() => setShiftOpen(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-success-subtle text-success-subtle-foreground border border-success/25 hover:bg-success/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={isAr ? "إدارة الوردية الحالية ومطابقة الصندوق" : "Manage current shift & cash drawer"}
            >
              <span className="h-2 w-2 rounded-full bg-success" />
              <span>{isAr ? `الوردية مفتوحة: ${cashierName}` : `Shift Open: ${cashierName}`}</span>
              <span className="text-[11px] opacity-80 tabular-data">
                ({isAr ? "عهدة:" : "Float:"}{" "}
                {formatNumber(currentShift.openingFloatHalalas / 100, locale, { maximumFractionDigits: 2 })}{" "}
                {isAr ? "ر.س" : "SAR"})
              </span>
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="destructive"
                size="xs"
                onClick={() => setShiftOpen(true)}
                className="font-semibold"
              >
                <AlertTriangle className="h-3.5 w-3.5 me-1" />
                {isAr ? "لا توجد وردية مفتوحة - افتح وردية [F9]" : "No open shift — Open Shift [F9]"}
              </Button>
              <Button
                type="button"
                variant="success"
                size="xs"
                onClick={() => handleQuickOpenShift()}
                disabled={openShiftMutation.isPending}
                className="font-semibold"
                title={isAr ? "فتح الوردية فوراً بعهدة 500 ر.س" : "Quick-open shift with 500 SAR float"}
              >
                <Zap className="h-3.5 w-3.5 me-1" />
                {isAr ? "فتح سريع (500 ر.س)" : "Quick Open (500 SAR)"}
              </Button>
            </div>
          )}
        </div>

        {/* Right / End: Offline Badge, Shortcuts, Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Offline Badge */}
          {!isOnline ? (
            <Badge
              variant="destructive"
              className="flex items-center gap-1 py-1 px-2.5 text-xs font-semibold"
            >
              <WifiOff className="h-3.5 w-3.5" />
              <span>{isAr ? "وضع عدم الاتصال" : "Offline mode"}</span>
            </Badge>
          ) : (
            <div className="hidden sm:flex items-center gap-1 text-[11px] text-muted-foreground font-medium">
              <Wifi className="h-3.5 w-3.5 text-success" />
              <span>{isAr ? "متصل بالنظام والسحابة" : t.pos.onlineStatus}</span>
            </div>
          )}

          {/* Quick Reprint Last Receipt Button (Decoupled from checkout) */}
          {lastConfirmedReceipt && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setCurrentReceipt({
                  ...lastConfirmedReceipt,
                  isReprint: true,
                  reprintCount: (lastConfirmedReceipt.reprintCount || 0) + 1,
                });
                setReceiptOpen(true);
              }}
              className="h-8 text-xs border-success/40 text-success bg-success-subtle hover:bg-success/15 font-semibold flex items-center gap-1.5"
              title={
                isAr
                  ? "إعادة طباعة آخر إيصال تم إصداره دون تعديل المبيعات أو المخزون [Ctrl+R]"
                  : "Reprint last receipt without modifying sales or stock [Ctrl+R]"
              }
            >
              <Printer className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {isAr
                  ? `إعادة طباعة آخر إيصال (${lastConfirmedReceipt.invoiceNumber})`
                  : `Reprint Last (${lastConfirmedReceipt.invoiceNumber})`}
              </span>
              <span className="sm:hidden">{isAr ? "إعادة طباعة" : "Reprint"}</span>
            </Button>
          )}

          {/* Parked Carts indicator */}
          {parkedCarts.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowParkedModal(true)}
              className="h-8 text-xs border-warning/40 text-warning bg-warning-subtle font-bold"
            >
              <PlayCircle className="h-3.5 w-3.5 me-1" />
              {isAr ? `معلقة (${parkedCarts.length})` : `Parked (${parkedCarts.length})`}
            </Button>
          )}

          {/* Supervisor approval PINs (admins and managers) */}
          {isPosApproverRole(userRole) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setPinDialogOpen(true)}
              className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <KeyRound className="h-4 w-4 me-1" />
              <span className="hidden md:inline">{isAr ? "رموز الاعتماد" : "Approval PINs"}</span>
              <span className="sr-only md:hidden">{isAr ? "رموز الاعتماد" : "Approval PINs"}</span>
            </Button>
          )}

          {/* Keyboard Shortcuts Helper */}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShortcutsOpen(true)}
            className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
            title={isAr ? "دليل اختصارات لوحة المفاتيح [F1]" : "Keyboard shortcuts [F1]"}
          >
            <Keyboard className="h-4 w-4 me-1" />
            <span className="hidden md:inline">{isAr ? "الاختصارات [F1]" : "Shortcuts [F1]"}</span>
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
            <span>{isAr ? "الوردية [F9]" : "Shift [F9]"}</span>
          </Button>
        </div>
      </div>

      {/* ================= PENDING / RETRY ALERT PANEL (IMPECCABLE REFINED) ================= */}
      {(lastPendingError || pendingTxKey) && (
        <div
          dir={dir}
          role="alert"
          aria-live="assertive"
          className={`border-b px-4 py-3 text-xs transition-colors duration-200 ${
            pendingResolutionStatus === "failed"
              ? "bg-rose-500/10 border-rose-500/30 text-rose-950 dark:text-rose-100"
              : "bg-amber-500/15 border-amber-500/30 text-amber-950 dark:text-amber-100"
          }`}
        >
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              {pendingResolutionStatus === "failed" ? (
                <XCircle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              )}
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-sm">
                    {pendingResolutionStatus === "failed"
                      ? isAr
                        ? "فشل مؤكد قبل التسجيل"
                        : "Confirmed failure before recording"
                      : isAr
                        ? "تنبيه معاملة معلقة - حماية من تكرار الخصم"
                        : "Pending transaction - double-charge protection"}
                  </span>
                  <Badge
                    variant={pendingResolutionStatus === "failed" ? "destructive" : "outline"}
                    className="font-mono text-[11px] px-2 py-0.5"
                  >
                    {isAr ? "مفتاح:" : "Key:"} {pendingTxKey || checkoutSessionKey}
                  </Badge>
                </div>
                <p className="text-muted-foreground dark:text-amber-200/80 leading-relaxed">
                  {pendingResolutionStatus === "failed"
                    ? isAr
                      ? "أكد الخادم أن العملية لم تُسجل ولم يُخصم أي مبلغ. يمكنك المتابعة بأمان واختيار طريقة دفع بديلة."
                      : "The server confirmed nothing was recorded or charged. You can safely continue with another payment method."
                    : lastPendingError ||
                      (isAr
                        ? "انقطع الرد من الخادم أو لم تتأكد النتيجة. تم حظر بدء بيع بديل لهذه السلة حتى تُحسم حالة العملية لتفادي تكرار الخصم على العميل."
                        : "The server didn't respond or the result is unconfirmed. Another sale for this cart is blocked until it resolves, so the customer isn't charged twice.")}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap w-full md:w-auto justify-end">
              {/* Button 1: Query server status */}
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={isResolvingPending}
                onClick={() => resolvePendingTransaction()}
                className="min-h-[44px] px-4 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white flex items-center gap-1.5 shadow-sm"
              >
                <RefreshCw className={`h-4 w-4 ${isResolvingPending ? "animate-spin" : ""}`} />
                <span>
                  {isResolvingPending
                    ? isAr
                      ? "جاري الاستعلام..."
                      : "Checking..."
                    : isAr
                      ? "استعلام حالة المعاملة"
                      : "Check transaction status"}
                </span>
              </Button>

              {/* Button 2: Safe retry with same idempotency key */}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isResolvingPending}
                onClick={() => setPaymentOpen(true)}
                className="min-h-[44px] px-4 text-xs font-semibold border-amber-600/40 hover:bg-amber-500/20"
              >
                {isAr ? "إعادة المحاولة بنفس المفتاح" : "Retry with the same key"}
              </Button>

              {/* Button 3: Proceed with cart if failure confirmed */}
              {pendingResolutionStatus === "failed" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setLastPendingError(null);
                    setPendingTxKey(null);
                    setPendingResolutionStatus(null);
                    const freshKey = `pos_pay_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
                    setCheckoutSessionKey(freshKey);
                    setPaymentOpen(true);
                  }}
                  className="min-h-[44px] px-4 text-xs font-semibold"
                >
                  {isAr ? "المتابعة واختيار طريقة دفع أخرى" : "Continue with another payment method"}
                </Button>
              ) : (
                /* Disabled button explaining alternate sale protection */
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={true}
                  title={
                    isAr
                      ? "محظور: لا يمكن بدء بيع بديل لهذه السلة حتى تُحسم العملية لدى الخادم لتجنب تكرار الخصم"
                      : "Blocked: another sale for this cart can't start until the server resolves this payment, to avoid charging twice"
                  }
                  className="min-h-[44px] px-3 text-xs text-muted-foreground opacity-60 cursor-not-allowed flex items-center gap-1"
                >
                  <Ban className="h-3.5 w-3.5" />
                  <span>{isAr ? "بدء بيع بديل (محظور حتى تُحسم)" : "New sale (blocked until resolved)"}</span>
                </Button>
              )}

              {/* Button 4: Clear cart & cancel completely */}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setCartItems([]);
                  setLastPendingError(null);
                  setPendingTxKey(null);
                  setPendingResolutionStatus(null);
                  const freshKey = `pos_pay_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
                  setCheckoutSessionKey(freshKey);
                  if (typeof window !== "undefined") {
                    sessionStorage.removeItem("openvpm_pos_pending_key");
                    sessionStorage.removeItem("openvpm_pos_pending_error");
                    sessionStorage.removeItem("openvpm_pos_cart");
                    sessionStorage.setItem("openvpm_pos_session_key", freshKey);
                  }
                  toast.info(isAr ? "تم تفريغ السلة وإلغاء المعاملة بالكامل." : "Cart cleared and the transaction cancelled.");
                }}
                className="min-h-[44px] px-3 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
              >
                {isAr ? "تفريغ السلة وإلغاء المعاملة" : "Clear cart and cancel"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ================= OFFLINE POLICY ALERT BANNER ================= */}
      {showOfflineAlert && (
        <div className="bg-warning-subtle border-b border-warning/30 px-4 py-2 flex items-center justify-between text-xs text-warning-subtle-foreground">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-warning shrink-0" />
            <span>
              {isAr ? (
                <>
                  <strong>تنبيه سياسة العمل دون اتصال:</strong> يتم السماح بالمدفوعات النقدية والبطاقات اليدوية
                  محلياً. سيتم تعليق مزامنة أجهزة نقاط البيع الخارجية ومزامنة المخزون فور عودة الاتصال تلقائياً.
                </>
              ) : (
                <>
                  <strong>Offline Mode Policy:</strong> Cash and manual card payments remain available locally. External terminals and stock sync resume automatically when connection returns.
                </>
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowOfflineAlert(false)}
            className="text-xs underline font-semibold ms-2"
          >
            {isAr ? "إخفاء" : "Dismiss"}
          </button>
        </div>
      )}

      {/* ================= BARCODE SCANNER WEDGE (STICKY TOP) ================= */}
      <div className="px-3.5 py-2 border-b border-border bg-card/40">
        <BarcodeScannerWedge
          onScan={handleBarcodeScanned}
          placeholder={
            isAr
              ? "امسح الباركود بجهاز القارئ أو أدخل الرمز يدوياً... [Enter]"
              : "Scan barcode or enter SKU/code manually... [Enter]"
          }
        />
      </div>

      {/* ================= MAIN SPLIT WORKSPACE ================= */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 lg:overflow-hidden">
        {/* Right Area (7 Cols in RTL): Catalog Items & Services Grid */}
        <div className="lg:col-span-7 xl:col-span-8 flex flex-col lg:h-full lg:overflow-hidden">
          <ItemGrid
            ref={itemGridRef}
            onSelectItem={handleSelectItem}
            selectedItemIds={selectedItemIds}
            className="flex-1"
          />
        </div>

        {/* Left Area (5 Cols in RTL): Customer Selection & Cart View */}
        <div className="lg:col-span-5 xl:col-span-4 flex flex-col lg:h-full gap-2.5 lg:overflow-hidden">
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
            onCheckout={() => {
              if (
                !supervisorApproval &&
                !isPosApproverRole(userRole) &&
                exceedsCashierDiscountLimit(
                  cartItems.map((item) => {
                    const unitPriceHalalas = Math.round(item.unitPrice * 100);
                    return {
                      unitPriceHalalas,
                      quantity: item.quantity,
                      lineDiscountHalalas: lineDiscountHalalasForPercent(
                        unitPriceHalalas,
                        item.quantity,
                        item.discountPercent
                      ),
                    };
                  })
                )
              ) {
                toast.error(
                  isAr
                    ? "الخصومات في هذه السلة تتجاوز حد الكاشير. افتح خصم أحد البنود واطلب اعتماد المشرف."
                    : "Discounts in this cart are over the cashier limit. Open a line discount and ask a supervisor to approve."
                );
                return;
              }
              if (pendingTxKey && pendingResolutionStatus === "unknown") {
                toast.error(
                  isAr
                    ? "لا يمكن بدء بيع بديل لهذه السلة حتى تُحسم حالة المعاملة المعلقة لدى الخادم."
                    : "A previous payment for this cart is still unresolved. Check its status before starting another sale."
                );
                return;
              }
              if (!currentShift || currentShift.status !== "open") {
                if (openShiftMutation.isPending) return;
                toast.info(
                  isAr
                    ? "جارٍ فتح الوردية بعهدة 500 ر.س تلقائياً للمتابعة..."
                    : "Opening a shift with a 500 SAR float to continue..."
                );
                handleQuickOpenShift()
                  .then(() => {
                    setPaymentOpen(true);
                  })
                  .catch(() => {
                    toast.error(
                      isAr ? "لا يمكن إتمام البيع: يجب فتح الوردية أولاً" : "Can't complete the sale: open a shift first"
                    );
                    setShiftOpen(true);
                  });
                return;
              }
              setPaymentOpen(true);
            }}
            onParkCart={handleParkCart}
            onRestoreParked={() => setShowParkedModal(true)}
            hasParkedCarts={parkedCarts.length > 0}
            userRole={userRole}
            approval={supervisorApproval}
            className="flex-1"
          />
        </div>
      </div>

      <SupervisorPinDialog
        open={pinDialogOpen}
        onOpenChange={setPinDialogOpen}
        isAdmin={userRole === "admin"}
        currentUserId={session?.user?.id}
      />

      {/* ================= PAYMENT DIALOG ================= */}
      <PaymentDialog
        open={paymentOpen}
        onOpenChange={setPaymentOpen}
        totalAmount={cartTotals.grandTotal}
        onConfirmPayment={handleConfirmPayment}
        customerName={selectedCustomer.name}
        isSubmitting={isCheckingOut}
        sessionIdempotencyKey={checkoutSessionKey}
      />

      {/* ================= SHIFT DIALOG ================= */}
      <ShiftDialog
        open={shiftOpen}
        onOpenChange={setShiftOpen}
        currentShift={currentShift}
        onOpenShift={handleOpenShift}
        onCloseShift={handleCloseShift}
        cashierName={cashierName}
        isSubmitting={openShiftMutation.isPending || closeShiftMutation.isPending}
        registers={availableRegisters.map((r: any) => ({
          id: r.register.id,
          name: r.register.name,
          code: r.register.code,
        }))}
      />

      {/* ================= CLEAR CART CONFIRMATION ================= */}
      <ActionConfirmationDialog
        open={clearCartOpen}
        title={isAr ? "تفريغ سلة المبيعات" : "Clear Cart"}
        description={
          isAr
            ? `هل أنت متأكد من مسح جميع عناصر السلة (${cartItems.length} أصناف)؟ يمكنك تعليق الفاتورة بدلاً من ذلك إذا أردت الرجوع إليها لاحقاً.`
            : `Clear all ${cartItems.length} items from the cart? You can park the cart instead if you want to resume it later.`
        }
        confirmLabel={isAr ? "تفريغ السلة" : "Clear Cart"}
        confirmVariant="destructive"
        onCancel={() => setClearCartOpen(false)}
        onConfirm={confirmClearCart}
      />

      {/* ================= RECEIPT PREVIEW DIALOG ================= */}
      <ReceiptPreviewDialog
        open={receiptOpen}
        onOpenChange={setReceiptOpen}
        receipt={currentReceipt}
      />

      {/* ================= PARKED CARTS MODAL ================= */}
      <Dialog open={showParkedModal} onOpenChange={setShowParkedModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm font-bold flex items-center gap-2">
              <PauseCircle className="h-4 w-4 text-warning" />
              <span>
                {isAr
                  ? `الفواتير المعلقة في الوردية (${parkedCarts.length})`
                  : `Parked Carts (${parkedCarts.length})`}
              </span>
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-2 py-2 max-h-72 overflow-y-auto">
            {parkedCarts.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-4">
                {isAr ? "لا توجد فواتير معلقة حالياً." : "No parked carts."}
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
                        {p.items.length} {isAr ? "أصناف • إجمالي:" : "items • Total:"}{" "}
                        <span className="font-bold text-foreground">
                          {pTotals.grandTotal.toFixed(2)} {isAr ? "ر.س" : "SAR"}
                        </span>
                      </div>
                      <div className="text-[10px] text-muted-foreground font-mono mt-0.5">
                        {isAr ? "عُلقت في:" : "Parked at:"}{" "}
                        {formatTime(p.savedAt, locale)}
                      </div>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      onClick={() => handleRestoreParked(p.id)}
                      className="h-8 text-xs bg-primary hover:bg-primary/90 text-primary-foreground font-bold"
                    >
                      {isAr ? "استرجاع للسلة" : "Resume"}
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
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <Keyboard className="h-5 w-5 text-primary" />
              <span>
                {isAr ? "اختصارات لوحة المفاتيح لنقطة البيع" : "POS keyboard shortcuts"}
              </span>
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-2 py-2 text-xs">
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>{isAr ? "التركيز على حقل البحث في الأصناف:" : "Focus catalog search:"}</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [F2]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>{isAr ? "إتمام الدفع وفتح نافذة التحصيل:" : "Proceed to checkout:"}</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [F4]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>{isAr ? "التبديل بين عميل نقدي وعميل مسجل:" : "Toggle walk-in vs registered customer:"}</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [F8]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>{isAr ? "إدارة الوردية ومطابقة الصندوق:" : "Manage shift & Z-Report:"}</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [F9]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>{isAr ? "إغلاق أية نافذة مفتوحة / إلغاء:" : "Close open modal / cancel:"}</span>
              <kbd className="px-2 py-1 bg-background rounded border text-xs font-mono font-bold shadow-xs">
                [Escape]
              </kbd>
            </div>
            <div className="flex justify-between items-center p-2 rounded bg-muted/40 border border-border">
              <span>{isAr ? "مسح الباركود بجهاز القارئ:" : "Hardware barcode scan:"}</span>
              <span className="text-[11px] text-muted-foreground">
                {isAr ? "تلقائي عند المسح في أي وقت" : "Automatic anytime"}
              </span>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

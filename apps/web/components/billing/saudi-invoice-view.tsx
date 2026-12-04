"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import {
  FileText,
  CheckCircle2,
  AlertCircle,
  Download,
  CreditCard,
  RotateCcw,
  Lock,
  Calendar,
  Building2,
  User,
  PawPrint,
  Clock,
  Printer,
  ChevronDown,
  ChevronUp,
  Receipt,
  FileCheck,
  ShieldCheck,
  ShieldAlert,
  BadgeAlert,
  Loader2,
  Banknote,
  Smartphone,
  Info,
  Barcode,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import { PaymentDialog } from "./payment-dialog";
import { CreditNoteDialog } from "./credit-note-dialog";
import { InvoicePrintActions } from "./invoice-print-actions";
import { type ThermalReceiptData } from "./thermal-receipt-view";
import { formatRiyadhDateTime } from "@/lib/locale/format";
import { useTranslation } from "@/lib/i18n";
import {
  halalasToSarString,
  moneyToHalalas,
} from "./billing-money";
import { invoiceLineFigures, splitCreditByInvoice, type LineFigures } from "./invoice-figures";
import {
  generateSaudiInvoicePdf,
  generateSaudiCreditNotePdf,
  formatSaudiDateTime,
  type SaudiInvoicePdfData,
  type SaudiInvoiceStatus,
  type SaudiInvoiceLineItem,
} from "@/lib/pdf/saudi-invoice-pdf";
import { ensurePdfFonts } from "@/lib/pdf/fonts";
import { printElement } from "@/lib/print/print-element";
import {
  generateZatcaTlv,
  isValidSaudiVatNumber,
} from "@/lib/billing/zatca-qr";

export interface SaudiInvoiceViewProps {
  invoice: {
    id: string;
    invoiceNumber?: string | null;
    status: string;
    subtotal: string | number | null;
    tax: string | number | null;
    total: string | number | null;
    paidAmount: string | number | null;
    adjustedAmount?: string | number | null;
    dueDate?: string | null;
    createdAt?: Date | string | null;
    issuedAt?: Date | string | null;
    printedAt?: Date | string | null;
    documentType?: "tax_invoice" | "simplified_tax_invoice" | "credit_note" | "debit_note" | string;
    isEstimate?: boolean;
    appointmentId?: string | null;
    clientId?: string | null;
    clientFirstName?: string | null;
    clientLastName?: string | null;
    clientEmail?: string | null;
    clientPhone?: string | null;
    clientVatNumber?: string | null;
    clientAddress?: string | null;
    patientId?: string | null;
    patientName?: string | null;
    patientSpecies?: string | null;
    patientBreed?: string | null;
    isTaxInclusive?: boolean;
    taxCategory?: string | null;
    currency?: string;
    zatcaQrPayload?: string | null;
    taxRegistrationStatus?: "registered" | "unregistered";
    items?: Array<{
      id: string;
      code?: string;
      description: string;
      arabicDescription?: string | null;
      quantity: number | string;
      unitPrice: number | string;
      discount?: number | string | null;
      taxable?: boolean | null;
      taxCategory?: string | null;
      vatRate?: number | string | null;
      vatAmount?: number | string | null;
      taxAmount?: number | string | null;
      grossAmount?: number | string | null;
      isTaxInclusive?: boolean | null;
      total: number | string;
      itemType: string;
      productBarcode?: string | null;
    }>;
  };
  practiceName?: string;
  practiceArabicName?: string;
  practiceVatNumber?: string;
  practiceAddress?: string;
  practicePhone?: string;
  /** Commercial registration (CR) number; omitted from documents when unknown. */
  practiceCrNumber?: string | null;
  branchName?: string;
  taxRegistrationStatus?: "registered" | "unregistered";
  canManageBilling?: boolean;
  onRefresh?: () => void;
}

const STATUS_CONFIG: Record<
  string,
  {
    labelAr: string;
    labelEn: string;
    badgeClass: string;
    icon: typeof CheckCircle2;
  }
> = {
  draft: {
    labelAr: "مسودة",
    labelEn: "Draft",
    badgeClass: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-300",
    icon: Clock,
  },
  issued: {
    labelAr: "صادرة ومثبتة",
    labelEn: "Issued",
    badgeClass: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300 border-blue-200",
    icon: FileCheck,
  },
  sent: {
    labelAr: "صادرة",
    labelEn: "Issued",
    badgeClass: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300 border-blue-200",
    icon: FileCheck,
  },
  partially_paid: {
    labelAr: "مدفوعة جزئياً",
    labelEn: "Partially Paid",
    badgeClass: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300 border-amber-200",
    icon: CreditCard,
  },
  partial: {
    labelAr: "مدفوعة جزئياً",
    labelEn: "Partially Paid",
    badgeClass: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300 border-amber-200",
    icon: CreditCard,
  },
  paid: {
    labelAr: "مدفوعة بالكامل",
    labelEn: "Fully Paid",
    badgeClass: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-200",
    icon: CheckCircle2,
  },
  credited: {
    labelAr: "إشعار دائن",
    labelEn: "Credited",
    badgeClass: "bg-purple-50 text-purple-700 dark:bg-purple-950 dark:text-purple-300 border-purple-200",
    icon: RotateCcw,
  },
  overdue: {
    labelAr: "متأخرة السداد",
    labelEn: "Overdue",
    badgeClass: "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300 border-red-200",
    icon: AlertCircle,
  },
  void: {
    labelAr: "ملغاة",
    labelEn: "Void",
    badgeClass: "bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400 border-gray-300",
    icon: AlertCircle,
  },
};

function formatSar(amount: number | string | null | undefined): string {
  const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
  if (!Number.isFinite(n)) return "0.00 ر.س.";
  return `${n.toFixed(2)} ر.س.`;
}

function formatHalalas(halalas: number): string {
  return `${halalasToSarString(halalas)} ر.س.`;
}

export function SaudiInvoiceView({
  invoice,
  // No placeholder seller data: a made-up VAT number, address or phone would
  // be printed on a real clinic's tax invoice and encoded in its ZATCA QR.
  // Without a valid VAT number the document is shown as unregistered.
  practiceName = "",
  practiceArabicName,
  practiceVatNumber,
  practiceAddress,
  practicePhone,
  practiceCrNumber,
  branchName,
  taxRegistrationStatus = "registered",
  canManageBilling = true,
  onRefresh,
}: SaudiInvoiceViewProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();

  // Modals state
  const [isPaymentOpen, setIsPaymentOpen] = useState(false);
  const [isCreditNoteOpen, setIsCreditNoteOpen] = useState(false);
  const [isIssueConfirmOpen, setIsIssueConfirmOpen] = useState(false);
  const [isIssuing, setIsIssuing] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [dynamicPrintedAt, setDynamicPrintedAt] = useState<Date | null>(null);

  // Registration check
  const isClinicRegistered = useMemo(() => {
    if (taxRegistrationStatus === "unregistered") return false;
    if (invoice.taxRegistrationStatus === "unregistered") return false;
    return isValidSaudiVatNumber(practiceVatNumber);
  }, [taxRegistrationStatus, invoice.taxRegistrationStatus, practiceVatNumber]);

  // Queries for live payments and adjustments/credit notes
  const paymentsQuery = trpc.billing.listPayments.useQuery(
    { invoiceId: invoice.id },
    { staleTime: 30_000 }
  );
  const adjustmentsQuery = trpc.billing.listAdjustments.useQuery(
    { invoiceId: invoice.id },
    { staleTime: 30_000 }
  );
  const saudiLedgerQuery = trpc.saudiBilling.getPaymentLedger.useQuery(
    { invoiceId: invoice.id },
    { staleTime: 30_000 }
  );
  const saudiCreditNotesQuery = trpc.saudiBilling.listCreditNotes.useQuery(
    { invoiceId: invoice.id },
    { staleTime: 30_000 }
  );

  // Payments live in two ledgers: the Saudi one (POS and these dialogs) and the
  // core one (card checkout, offline, older payments).
  const recordedPayments = useMemo(() => {
    const ledger = saudiLedgerQuery.data ?? [];
    const ledgerIds = new Set(ledger.map((p) => p.id));
    return [
      ...ledger.map((p) => ({
        id: p.id,
        receivedAt: p.receivedAt,
        method: p.method as string,
        amount: p.isRefund ? `-${p.amount}` : p.amount,
        notes: p.transactionRef || p.notes,
      })),
      ...(paymentsQuery.data ?? [])
        .filter((p) => !ledgerIds.has(p.id))
        .map((p) => ({
          id: p.id,
          receivedAt: p.receivedAt,
          method: p.method as string,
          amount: p.amount,
          notes: p.notes,
        })),
    ];
  }, [saudiLedgerQuery.data, paymentsQuery.data]);

  // Derived financial figures
  const totalNumber = useMemo(() => {
    const t = Number(invoice.total ?? 0);
    return Number.isFinite(t) ? t : 0;
  }, [invoice.total]);

  const subtotalNumber = useMemo(() => {
    const s = Number(invoice.subtotal ?? 0);
    return Number.isFinite(s) ? s : 0;
  }, [invoice.subtotal]);

  const taxNumber = useMemo(() => {
    const tx = Number(invoice.tax ?? 0);
    return Number.isFinite(tx) ? tx : 0;
  }, [invoice.tax]);

  const paidAmountNumber = useMemo(() => {
    const p = Number(invoice.paidAmount ?? 0);
    return Number.isFinite(p) ? p : 0;
  }, [invoice.paidAmount]);

  const adjustedAmountNumber = useMemo(() => {
    const a = Number(invoice.adjustedAmount ?? 0);
    return Number.isFinite(a) ? a : 0;
  }, [invoice.adjustedAmount]);

  // Balance and status are decided in whole halalas: float subtraction such
  // as 100.10 - 50.05 - 50.05 left a 0.00000000000001 "balance" that kept a
  // settled invoice partially paid.
  const totalHalalas = moneyToHalalas(invoice.total);
  const paidHalalas = moneyToHalalas(invoice.paidAmount);
  const adjustedHalalas = moneyToHalalas(invoice.adjustedAmount);
  const balanceDueHalalas = Math.max(0, totalHalalas - paidHalalas - adjustedHalalas);
  const balanceDueNumber = balanceDueHalalas / 100;

  // Determine Saudi display status
  const currentStatus = useMemo((): string => {
    if (invoice.status === "void") return "void";
    if (invoice.status === "draft") return "draft";
    if (adjustedHalalas >= totalHalalas && totalHalalas > 0) return "credited";
    if (paidHalalas + adjustedHalalas >= totalHalalas && totalHalalas > 0)
      return "paid";
    if (paidHalalas > 0 || adjustedHalalas > 0) return "partially_paid";
    if (invoice.status === "overdue") return "overdue";
    return "issued";
  }, [invoice.status, totalHalalas, paidHalalas, adjustedHalalas]);

  // Per-line figures from what this invoice charged, not from the clinic's
  // current VAT registration (that only decides the VAT number and the QR).
  const figuresById = useMemo(() => invoiceLineFigures(invoice), [invoice]);
  const lineFigures = (it: { id: string }): LineFigures =>
    figuresById.get(it.id) ?? {
      qty: 1,
      unitHalalas: 0,
      netHalalas: 0,
      vatHalalas: 0,
      grossHalalas: 0,
      ratePercent: 0,
    };

  // The rate this invoice charged (seed and imported invoices may not be at
  // 15%); none when its lines carry different rates.
  const vatRateSuffix = useMemo(() => {
    const rates = new Set<number>();
    for (const line of figuresById.values()) {
      if (line.ratePercent > 0) rates.add(line.ratePercent);
    }
    return rates.size === 1 ? ` (${[...rates][0]}%)` : "";
  }, [figuresById]);

  const statusMeta = STATUS_CONFIG[currentStatus] ?? STATUS_CONFIG.draft;
  const StatusIcon = statusMeta.icon;

  const clientFullName = [invoice.clientFirstName, invoice.clientLastName]
    .filter(Boolean)
    .join(" ");

  const items = useMemo(() => invoice.items ?? [], [invoice.items]);

  // Check if Standard Tax Invoice (B2B) vs Simplified Tax Invoice (B2C)
  const isStandardInvoice = useMemo(() => {
    if (invoice.documentType === "tax_invoice") return true;
    if (invoice.documentType === "simplified_tax_invoice") return false;
    return Boolean(invoice.clientVatNumber && invoice.clientVatNumber.trim().length > 0);
  }, [invoice.documentType, invoice.clientVatNumber]);

  // Fixed immutable document issue timestamp
  const fixedIssuedAt = useMemo(() => {
    return invoice.issuedAt || invoice.createdAt || new Date();
  }, [invoice.issuedAt, invoice.createdAt]);

  // ZATCA QR Code Payload (generated or provided)
  const zatcaQrPayload = useMemo((): string | null => {
    if (!isClinicRegistered) return null;
    if (invoice.zatcaQrPayload) return invoice.zatcaQrPayload;

    try {
      const issueTimeStr =
        typeof fixedIssuedAt === "string"
          ? fixedIssuedAt
          : new Date(fixedIssuedAt).toISOString();

      return generateZatcaTlv({
        sellerName: practiceArabicName || practiceName,
        vatNumber: practiceVatNumber ?? "",
        timestamp: issueTimeStr,
        total: totalNumber.toFixed(2),
        vatTotal: taxNumber.toFixed(2),
        isTaxRegistered: true,
      });
    } catch (e) {
      console.warn("Failed to generate ZATCA TLV payload:", e);
      return null;
    }
  }, [
    isClinicRegistered,
    invoice.zatcaQrPayload,
    fixedIssuedAt,
    practiceArabicName,
    practiceName,
    practiceVatNumber,
    totalNumber,
    taxNumber,
  ]);

  // Thermal Receipt Data for 80mm POS Receipt Preview and Print
  const thermalReceiptData = useMemo((): ThermalReceiptData => {
    return {
      invoiceNumber: invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8).toUpperCase()}`,
      issuedAt: fixedIssuedAt,
      printedAt: dynamicPrintedAt || new Date(),
      status: currentStatus,
      documentType: isStandardInvoice ? "tax_invoice" : "simplified_tax_invoice",
      seller: {
        name: practiceName,
        arabicName: practiceArabicName || practiceName,
        vatNumber: isClinicRegistered ? practiceVatNumber : null,
        crNumber: practiceCrNumber || undefined,
        branchName: branchName || null,
        address: practiceAddress,
        phone: practicePhone,
        taxRegistrationStatus: isClinicRegistered ? "registered" : "unregistered",
        isTaxRegistered: isClinicRegistered,
      },
      buyer: {
        name: clientFullName || (isStandardInvoice ? "شركة العميل" : "عميل عام"),
        phone: invoice.clientPhone ?? null,
        vatNumber: invoice.clientVatNumber ?? null,
      },
      patient: invoice.patientName
        ? {
            name: invoice.patientName,
            species: invoice.patientSpecies ?? null,
            breed: invoice.patientBreed ?? null,
          }
        : undefined,
      cashierName: "كاشير العيادة",
      items: items.map((it) => {
        const line = lineFigures(it);
        return {
          id: it.id,
          code: it.itemType,
          description: it.description,
          arabicDescription: it.arabicDescription,
          quantity: line.qty,
          unitPriceSar: halalasToSarString(line.unitHalalas),
          vatAmountSar: halalasToSarString(line.vatHalalas),
          lineTotalSar: halalasToSarString(line.grossHalalas),
          vatRatePercent: line.ratePercent,
          productBarcode: it.productBarcode,
        };
      }),
      summary: {
        taxableSubtotalSar: subtotalNumber,
        taxAmountSar: taxNumber,
        totalSar: totalNumber,
        paidAmountSar: paidAmountNumber,
        balanceDueSar: balanceDueNumber,
      },
      payments: recordedPayments.map((p) => ({
        id: p.id,
        receivedAt: p.receivedAt,
        method: p.method,
        amount: p.amount,
        reference: p.notes,
      })),
      zatcaQrPayload: isClinicRegistered ? zatcaQrPayload : null,
    };
  }, [
    invoice.invoiceNumber,
    invoice.id,
    invoice.clientPhone,
    invoice.clientVatNumber,
    invoice.patientName,
    invoice.patientSpecies,
    invoice.patientBreed,
    fixedIssuedAt,
    dynamicPrintedAt,
    currentStatus,
    isStandardInvoice,
    practiceName,
    practiceArabicName,
    isClinicRegistered,
    practiceVatNumber,
    branchName,
    practiceAddress,
    practicePhone,
    practiceCrNumber,
    clientFullName,
    items,
    subtotalNumber,
    taxNumber,
    totalNumber,
    paidAmountNumber,
    balanceDueNumber,
    recordedPayments,
    figuresById,
    zatcaQrPayload,
  ]);

  // Mutations
  const issueSaudiInvoice = trpc.saudiBilling.issueInvoice.useMutation();

  // Action: Issue Invoice (Locks lines snapshot)
  const handleConfirmIssueInvoice = async () => {
    if (isIssuing) return;
    setIsIssuing(true);
    try {
      // No fallback: marking the invoice "sent" after any failure would skip
      // ZATCA issuance and the line lock while reporting success.
      await issueSaudiInvoice.mutateAsync({ invoiceId: invoice.id });

      toast.success(
        isAr
          ? "تم إصدار الفاتورة الضريبية وقفل البنود بنجاح"
          : "Tax invoice issued and its lines locked"
      );
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate({ id: invoice.id });
      utils.billing.arSummary.invalidate();
      utils.saudiBilling.getPaymentLedger.invalidate({ invoiceId: invoice.id });
      utils.saudiBilling.listCreditNotes.invalidate({ invoiceId: invoice.id });
      utils.saudiBilling.listInvoices.invalidate();
      utils.saudiBilling.getInvoice.invalidate({ id: invoice.id });
      onRefresh?.();
      setIsIssueConfirmOpen(false);
    } catch (err: any) {
      console.error("Failed to issue invoice:", err);
      toast.error(err?.message || (isAr ? "فشل إصدار الفاتورة" : "Couldn't issue the invoice"));
    } finally {
      setIsIssuing(false);
    }
  };

  // Action: Download Tax Invoice PDF
  const handleDownloadPdf = async () => {
    setIsDownloadingPdf(true);
    setDynamicPrintedAt(new Date());
    try {
      const pdfData: SaudiInvoicePdfData = {
        documentType: isStandardInvoice ? "tax_invoice" : "simplified_tax_invoice",
        invoiceNumber: invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8).toUpperCase()}`,
        issueDate: fixedIssuedAt,
        issuedAt: fixedIssuedAt,
        printedAt: new Date(),
        dueDate: invoice.dueDate ? new Date(invoice.dueDate) : undefined,
        status: (currentStatus as SaudiInvoiceStatus) || "issued",
        practiceName,
        practiceArabicName,
        branchName,
        vatNumber: isClinicRegistered ? practiceVatNumber : undefined,
        taxRegistrationStatus: isClinicRegistered ? "registered" : "unregistered",
        isTaxRegistered: isClinicRegistered,
        crNumber: practiceCrNumber || undefined,
        practiceAddress,
        practicePhone,
        clientName: clientFullName || (isStandardInvoice ? "شركة العميل" : "عميل عام"),
        clientVatNumber: invoice.clientVatNumber ?? undefined,
        clientAddress: invoice.clientAddress ?? undefined,
        clientPhone: invoice.clientPhone ?? undefined,
        clientEmail: invoice.clientEmail ?? undefined,
        patientName: invoice.patientName ?? undefined,
        zatcaQrPayload: isClinicRegistered ? (zatcaQrPayload ?? undefined) : undefined,
        items: items.map((it): SaudiInvoiceLineItem => {
          const line = lineFigures(it);
          return {
            id: it.id,
            code: it.code || it.itemType,
            description: it.description,
            arabicDescription: it.arabicDescription ?? undefined,
            quantity: line.qty,
            unitPrice: line.unitHalalas / 100,
            vatCategory: line.ratePercent > 0 ? "standard" : it.taxCategory === "standard_15" || !it.taxCategory ? "exempt" : it.taxCategory,
            vatRate: line.ratePercent,
            vatAmount: line.vatHalalas / 100,
            lineTotal: line.grossHalalas / 100,
          };
        }),
        summary: {
          taxableSubtotal: subtotalNumber,
          totalVat: taxNumber,
          totalAmountDue: totalNumber,
          paidAmount: paidAmountNumber,
          remainingBalance: balanceDueNumber,
        },
      };

      // Arabic needs the embedded font; Helvetica printed it as garbage.
      const fonts = await ensurePdfFonts();
      const doc = generateSaudiInvoicePdf(pdfData, { fonts });
      doc.save(`ZATCA-Invoice-${pdfData.invoiceNumber}.pdf`);
      toast.success(isAr ? "تم تنزيل الفاتورة الضريبية بصيغة PDF" : "Tax invoice PDF downloaded");
    } catch (err: any) {
      console.error("Failed to generate PDF:", err);
      toast.error(isAr ? "فشل تنزيل ملف الفاتورة PDF" : "Couldn't download the invoice PDF");
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  // Action: Download Credit Note PDF
  const handleDownloadCreditNotePdf = async (adj: {
    id: string;
    amount: string | number;
    reason?: string | null;
    createdAt?: Date | string | null;
  }) => {
    try {
      // Reverse the VAT this invoice charged, whatever the registration is now.
      const grossHalalas = Math.max(0, moneyToHalalas(adj.amount));
      const { netHalalas, vatHalalas, ratePercent } = splitCreditByInvoice(invoice, grossHalalas);
      const amt = grossHalalas / 100;
      const base = netHalalas / 100;
      const vat = vatHalalas / 100;

      const creditPdfData = {
        invoiceNumber: `CN-${adj.id.slice(0, 8).toUpperCase()}`,
        issueDate: adj.createdAt ? new Date(adj.createdAt) : new Date(),
        status: "credited" as const,
        practiceName,
        practiceArabicName,
        branchName,
        vatNumber: isClinicRegistered ? practiceVatNumber : undefined,
        taxRegistrationStatus: isClinicRegistered ? ("registered" as const) : ("unregistered" as const),
        isTaxRegistered: isClinicRegistered,
        crNumber: practiceCrNumber || undefined,
        practiceAddress,
        practicePhone,
        clientName: clientFullName || "عميل",
        clientVatNumber: invoice.clientVatNumber ?? undefined,
        clientAddress: invoice.clientAddress ?? undefined,
        clientPhone: invoice.clientPhone ?? undefined,
        clientEmail: invoice.clientEmail ?? undefined,
        creditNoteInfo: {
          originalInvoiceNumber:
            invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8).toUpperCase()}`,
          originalInvoiceDate: fixedIssuedAt,
          reasonText: adj.reason ?? "إشعار دائن ضريبي معتمد",
        },
        items: [
          {
            description: adj.reason || "إشعار دائن وتسوية ضريبية",
            quantity: 1,
            unitPrice: base,
            vatCategory: ratePercent > 0 ? "standard" : "exempt",
            vatRate: ratePercent,
            vatAmount: vat,
            lineTotal: amt,
          },
        ],
        summary: {
          taxableSubtotal: base,
          totalVat: vat,
          totalAmountDue: amt,
          paidAmount: 0,
          remainingBalance: 0,
        },
      };

      await ensurePdfFonts();
      const doc = generateSaudiCreditNotePdf(creditPdfData);
      doc.save(`ZATCA-CreditNote-${creditPdfData.invoiceNumber}.pdf`);
      toast.success(isAr ? "تم تنزيل الإشعار الدائن بصيغة PDF" : "Credit note PDF downloaded");
    } catch (e) {
      console.error("Failed to generate credit note PDF:", e);
      toast.error(isAr ? "فشل تنزيل الإشعار الدائن" : "Couldn't download the credit note PDF");
    }
  };

  // Prints the invoice alone. window.print() printed the billing list and
  // buttons around it, cut the invoice off on the right and stopped after
  // the first screen.
  const handlePrintA4 = () => {
    setDynamicPrintedAt(new Date());
    setTimeout(() => {
      const el = document.getElementById("saudi-invoice-a4-view");
      if (!el) return;
      printElement(el, {
        pageCss: "@page { size: A4 portrait; margin: 10mm; } body > * { border: none !important; padding: 0 !important; width: 100% !important; }",
        title: invoice.invoiceNumber || undefined,
      }).catch((err) => {
        console.error("Failed to print invoice:", err);
        toast.error(isAr ? "تعذرت طباعة الفاتورة" : "Couldn't print the invoice");
      });
    }, 100);
  };

  const isDraft = currentStatus === "draft";
  const isIssued = currentStatus === "issued" || currentStatus === "sent";
  const isVoid = currentStatus === "void";
  // A void invoice takes no payments or credit notes (the server rejects
  // both), and a fully credited one has nothing left to credit.
  const canRecordPayment =
    canManageBilling && !isDraft && !isVoid && balanceDueHalalas > 0;
  const canIssueCreditNote =
    canManageBilling &&
    !isDraft &&
    !isVoid &&
    totalHalalas > 0 &&
    adjustedHalalas < totalHalalas;

  return (
    <div
      id="saudi-invoice-a4-view"
      className="saudi-invoice-card space-y-6 rounded-xl border border-border bg-card p-6 shadow-sm text-start"
      dir="rtl"
    >
      {/* 1. Header Bar: Document Title, Standard vs Simplified, Status, and Actions */}
      <div className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-bold font-heading text-foreground">
              {isStandardInvoice ? "فاتورة ضريبية قياسية" : "فاتورة ضريبية مبسطة"}
            </h2>
            <span className="text-sm text-muted-foreground font-sans">
              / {isStandardInvoice ? "Standard Tax Invoice (B2B)" : "Simplified Tax Invoice (B2C)"}
            </span>

            <Badge
              variant="outline"
              className={`flex items-center gap-1.5 px-3 py-1 text-xs font-semibold border ${statusMeta.badgeClass}`}
            >
              <StatusIcon className="h-3.5 w-3.5" />
              <span>{statusMeta.labelAr}</span>
              <span className="opacity-70">({statusMeta.labelEn})</span>
            </Badge>

            {!isClinicRegistered && (
              <Badge variant="outline" className="border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300 text-xs">
                منشأة غير مسجلة بالضريبة
              </Badge>
            )}
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground font-mono">
            <span>
              رقم الفاتورة:{" "}
              <strong className="text-foreground">
                {invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8).toUpperCase()}`}
              </strong>
            </span>
            <span>•</span>
            <span>
              تاريخ الإصدار:{" "}
              <strong className="text-foreground">
                {formatRiyadhDateTime(fixedIssuedAt)}
              </strong>
            </span>
            {dynamicPrintedAt && (
              <>
                <span>•</span>
                <span className="text-primary font-medium">
                  تاريخ الطباعة: {formatRiyadhDateTime(dynamicPrintedAt)}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Action Buttons Toolbar (Print & Export) */}
        <div className="no-print flex flex-wrap items-center gap-2">
          {/* Issue Invoice Action (for drafts) */}
          {isDraft && canManageBilling && (
            <Button
              type="button"
              onClick={() => setIsIssueConfirmOpen(true)}
              className="gap-2 bg-primary hover:bg-primary/90 text-primary-foreground font-medium shadow-sm"
              size="sm"
            >
              <FileCheck className="h-4 w-4" />
              {isAr ? "إصدار الفاتورة الضريبية" : "Issue tax invoice"}
            </Button>
          )}

          {/* Record Payment Action */}
          {canRecordPayment && (
            <Button
              type="button"
              onClick={() => setIsPaymentOpen(true)}
              className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-medium shadow-sm"
              size="sm"
            >
              <CreditCard className="h-4 w-4" />
              {isAr ? "تسجيل دفعة" : "Record payment"}
            </Button>
          )}

          {/* Create Credit Note Action */}
          {canIssueCreditNote && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsCreditNoteOpen(true)}
              className="gap-2 border-amber-600/40 text-amber-700 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-xs"
              size="sm"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {isAr ? "إصدار إشعار دائن" : "Issue credit note"}
            </Button>
          )}

          {/* Invoice Print & Export Actions */}
          <InvoicePrintActions
            onPrintA4={handlePrintA4}
            onDownloadPdf={handleDownloadPdf}
            isDownloadingPdf={isDownloadingPdf}
            thermalReceiptData={thermalReceiptData}
            invoiceNumber={invoice.invoiceNumber || ""}
            isDraft={isDraft}
          />
        </div>
      </div>

      {/* 2. Immutable Line Items Compliance Banner */}
      {!isDraft && (
        <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900 dark:border-blue-900/50 dark:bg-blue-950/30 dark:text-blue-300">
          <Lock className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
          <div className="flex-1">
            <strong>بنود الفاتورة مقفلة نظامياً (Immutable Snapshot):</strong> تم اعتماد الفاتورة وتثبيت المبالغ بالهللات ولا يمكن تعديل أو حذف بنودها. أي تسوية مالية تتم عبر إصدار إشعار دائن مستقل.
          </div>
          <Badge variant="outline" className="border-blue-300 font-mono text-[10px] text-blue-700 dark:text-blue-300">
            ZATCA Phase 2 Locked
          </Badge>
        </div>
      )}

      {/* 3. Entities & Context Grid: Practice, Client (B2B vs B2C), Patient */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {/* Practice Block (Seller) */}
        <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
            <Building2 className="h-4 w-4" />
            <span>بيانات المنشأة الموردة (العيادة)</span>
          </div>
          <p className="font-bold text-sm text-foreground">{practiceArabicName || practiceName}</p>
          {branchName && (
            <p className="text-xs text-muted-foreground font-medium">الفرع: {branchName}</p>
          )}
          {isClinicRegistered ? (
            <p className="text-xs text-muted-foreground font-mono">
              الرقم الضريبي (15 رقم):{" "}
              <span className="font-bold text-foreground">{practiceVatNumber}</span>
            </p>
          ) : (
            <p className="text-xs font-bold text-amber-700 dark:text-amber-400">
              منشأة غير مسجلة في ضريبة القيمة المضافة
            </p>
          )}
          <p className="text-xs text-muted-foreground">{practiceAddress}</p>
          <p className="text-xs text-muted-foreground font-mono" dir="ltr">
            {practicePhone}
          </p>
        </div>

        {/* Client Block (Buyer - B2B vs B2C requirements) */}
        <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-1">
          <div className="flex items-center justify-between text-xs font-semibold text-primary">
            <div className="flex items-center gap-1.5">
              <User className="h-4 w-4" />
              <span>بيانات العميل (المشتري)</span>
            </div>
            <Badge variant="outline" className="text-[10px] px-1 py-0">
              {isStandardInvoice ? "مشتري تجاري (B2B)" : "فرد / مستهلك (B2C)"}
            </Badge>
          </div>

          <p className="font-bold text-sm text-foreground">
            {clientFullName || (isStandardInvoice ? "شركة العميل" : "عميل عام / غير مسجل")}
          </p>

          {/* Standard B2B requires Buyer TIN and Address */}
          {invoice.clientVatNumber ? (
            <p className="text-xs text-muted-foreground font-mono">
              الرقم الضريبي للمشتري (TIN):{" "}
              <span className="font-bold text-foreground">{invoice.clientVatNumber}</span>
            </p>
          ) : isStandardInvoice ? (
            <p className="text-[11px] text-amber-600">
              (مشتري تجاري بدون رقم ضريبي مسجل)
            </p>
          ) : null}

          {invoice.clientAddress && (
            <p className="text-xs text-muted-foreground">
              العنوان: {invoice.clientAddress}
            </p>
          )}

          {invoice.clientPhone && (
            <p className="text-xs text-muted-foreground font-mono" dir="ltr">
              {invoice.clientPhone}
            </p>
          )}
          {invoice.clientEmail && (
            <p className="text-xs text-muted-foreground font-mono truncate" dir="ltr">
              {invoice.clientEmail}
            </p>
          )}
        </div>

        {/* Patient Block (Veterinary Context) */}
        <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
            <PawPrint className="h-4 w-4" />
            <span>بيانات المريض البيطري</span>
          </div>
          {invoice.patientName ? (
            <>
              <p className="font-bold text-sm text-foreground">
                {invoice.patientName}
              </p>
              <p className="text-xs text-muted-foreground">
                {invoice.patientSpecies || "حيوان أليف"}{" "}
                {invoice.patientBreed ? `• ${invoice.patientBreed}` : ""}
              </p>
              {invoice.appointmentId && (
                <Link
                  href={`/encounters/${encodeURIComponent(invoice.appointmentId)}#charge-capture`}
                  className="no-print inline-block text-[11px] text-primary hover:underline font-medium mt-1"
                >
                  عرض سجل الزيارة الطبية المرتبطة ←
                </Link>
              )}
            </>
          ) : (
            <p className="text-xs text-muted-foreground py-2">
              خدمة أو مبيعات صيدلية مباشرة بدون ملف مريض
            </p>
          )}
        </div>
      </div>

      {/* 4. Line Items Table */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-foreground">
            بنود الفاتورة الضريبية / Invoice Line Items
          </h3>
          <span className="text-xs text-muted-foreground">
            الأسعار بالريال السعودي (SAR) محتسبة بالهللات
          </span>
        </div>

        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 border-b border-border text-muted-foreground font-medium">
              <tr>
                <th className="py-2.5 px-3 text-start w-10">#</th>
                <th className="py-2.5 px-3 text-start">الوصف / Description</th>
                <th className="py-2.5 px-3 text-start">النوع / الباركود</th>
                <th className="py-2.5 px-3 text-end">الكمية</th>
                <th className="py-2.5 px-3 text-end">سعر الوحدة</th>
                <th className="py-2.5 px-3 text-end">فئة الضريبة</th>
                <th className="py-2.5 px-3 text-end">مبلغ الضريبة</th>
                <th className="py-2.5 px-3 text-end font-semibold">المجموع شامل الضريبة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {items.length > 0 ? (
                items.map((item, idx) => {
                  const line = lineFigures(item);

                  return (
                    <tr key={item.id || idx} className="hover:bg-muted/20 transition-colors">
                      <td className="py-3 px-3 text-muted-foreground font-mono">{idx + 1}</td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-foreground">
                          {item.description}
                        </div>
                        {item.arabicDescription && (
                          <div className="text-[11px] text-muted-foreground">
                            {item.arabicDescription}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <span className="text-muted-foreground capitalize">
                          {item.itemType || "خدمة"}
                        </span>
                        {/* Distinct product barcode */}
                        {item.productBarcode && (
                          <div className="text-[10px] font-mono text-neutral-500 flex items-center gap-1 mt-0.5" title="باركود صيدلية / مستودع">
                            <Barcode className="h-3 w-3" />
                            <span>{item.productBarcode}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-end font-mono tabular-nums">
                        {typeof item.quantity === "number" ? item.quantity.toFixed(2) : item.quantity}
                      </td>
                      <td className="py-3 px-3 text-end font-mono tabular-nums">
                        {formatHalalas(line.unitHalalas)}
                      </td>
                      <td className="py-3 px-3 text-end">
                        <Badge variant="outline" className="text-[10px] font-mono px-1.5 py-0">
                          {line.ratePercent > 0 ? `${line.ratePercent}% أساسية` : "0% معفاة"}
                        </Badge>
                      </td>
                      <td className="py-3 px-3 text-end font-mono tabular-nums text-muted-foreground">
                        {formatHalalas(line.vatHalalas)}
                      </td>
                      <td className="py-3 px-3 text-end font-mono font-bold tabular-nums text-foreground">
                        {formatHalalas(line.grossHalalas)}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-muted-foreground">
                    لا توجد بنود مسجلة على هذه الفاتورة.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 5. Bottom Section: ZATCA QR Code (Left) & Financial Calculation (Right) */}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 items-start">
        {/* ZATCA QR Code & Legal Disclaimers (Left) */}
        <div className="rounded-lg border border-border bg-muted/10 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-emerald-600" />
            <h4 className="text-xs font-bold text-foreground">
              الامتثال الضريبي ورمز الاستجابة السريع (ZATCA QR)
            </h4>
          </div>

          {isClinicRegistered && zatcaQrPayload ? (
            <div className="flex flex-col sm:flex-row items-center gap-4 pt-1">
              {/* Quiet Zone Margins wrapper around QR code */}
              <div className="p-3 bg-white border border-border rounded-lg shadow-xs shrink-0">
                <QRCodeSVG
                  value={zatcaQrPayload}
                  size={130}
                  level="M"
                  marginSize={4}
                  fgColor="#000000"
                  bgColor="#ffffff"
                />
              </div>
              <div className="space-y-1.5 text-xs text-muted-foreground">
                <p className="font-semibold text-foreground">
                  رمز الفاتورة الإلكترونية المعتمد (ZATCA Phase 1 & 2)
                </p>
                <p className="text-[11px] leading-relaxed">
                  يتضمن اسم المنشأة، الرقم الضريبي (15 رقم)، الطابع الزمني الموثق، إجمالي الفاتورة، ومبلغ الضريبة مشفرة بصيغة TLV Base64 المعتمدة.
                </p>
                <p className="text-[10px] text-muted-foreground font-mono">
                  طابع الإصدار: {formatSaudiDateTime(fixedIssuedAt)}
                </p>
              </div>
            </div>
          ) : (
            <div className="p-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-300 space-y-1">
              <div className="flex items-center gap-1.5 font-bold">
                <ShieldAlert className="h-4 w-4 text-amber-600" />
                <span>المنشأة غير مسجلة في ضريبة القيمة المضافة</span>
              </div>
              <p className="text-[11px]">
                وفقاً لتعليمات هيئة الزكاة والضريبة والجمارك، لا يتم توليد رمز استجابة ضريبي (ZATCA QR) للمنشآت غير المسجلة ضريبياً أو المعفاة.
              </p>
            </div>
          )}

          <div className="border-t border-border pt-2 text-[11px] text-muted-foreground space-y-1">
            <p>• صادرة وفقاً للائحة التنفيذية لضريبة القيمة المضافة بالمملكة العربية السعودية.</p>
            {invoice.dueDate && (
              <p className="font-mono text-foreground font-medium">
                تاريخ استحقاق السداد: {invoice.dueDate}
              </p>
            )}
          </div>
        </div>

        {/* Financial Calculation Summary (Right) */}
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-2 font-mono text-xs">
          <div className="flex items-center justify-between text-muted-foreground">
            <span>المجموع الفرعي الخاضع للضريبة{vatRateSuffix}:</span>
            <span className="tabular-nums font-semibold">{formatSar(subtotalNumber)}</span>
          </div>

          <div className="flex items-center justify-between text-muted-foreground">
            <span>إجمالي ضريبة القيمة المضافة{vatRateSuffix}:</span>
            <span className="tabular-nums font-semibold">{formatSar(taxNumber)}</span>
          </div>

          <div className="flex items-center justify-between border-t border-border pt-2 text-sm font-bold text-foreground">
            <span>الإجمالي شامل ضريبة القيمة المضافة:</span>
            <span className="tabular-nums text-base">{formatSar(totalNumber)}</span>
          </div>

          <div className="flex items-center justify-between text-emerald-600 font-semibold pt-1">
            <span>المبلغ المدفوع (Paid):</span>
            <span className="tabular-nums">({formatSar(paidAmountNumber)})</span>
          </div>

          {adjustedAmountNumber > 0 && (
            <div className="flex items-center justify-between text-purple-600 font-semibold">
              <span>المخصوم بإشعارات دائنة (Credited):</span>
              <span className="tabular-nums">({formatSar(adjustedAmountNumber)})</span>
            </div>
          )}

          <div className="flex items-center justify-between border-t-2 border-border pt-2 text-sm font-bold">
            <span className={balanceDueNumber > 0 ? "text-destructive" : "text-emerald-600"}>
              المبلغ المستحق المتبقي (Balance Due):
            </span>
            <span
              className={`tabular-nums text-base ${
                balanceDueNumber > 0 ? "text-destructive font-black" : "text-emerald-600"
              }`}
            >
              {formatSar(balanceDueNumber)}
            </span>
          </div>
        </div>
      </div>

      {/* 6. Payment History Ledger Section */}
      <div className="space-y-3 border-t border-border pt-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-emerald-600" />
            <h3 className="text-sm font-bold text-foreground">
              سجل المدفوعات المسجلة (Payment Ledger)
            </h3>
          </div>
          {canRecordPayment && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsPaymentOpen(true)}
              className="no-print h-7 text-xs gap-1 text-emerald-700 border-emerald-300"
            >
              <CreditCard className="h-3 w-3" />
              {isAr ? "إضافة دفعة" : "Add payment"}
            </Button>
          )}
        </div>

        {paymentsQuery.isError || saudiLedgerQuery.isError ? (
          <div className="no-print flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
            <span>
              {isAr
                ? "تعذّر تحميل سجل المدفوعات. قد لا يظهر كل ما سُجّل على الفاتورة."
                : "Couldn't load the payment ledger, so recorded payments may be missing here."}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => {
                void paymentsQuery.refetch();
                void saudiLedgerQuery.refetch();
              }}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : paymentsQuery.isLoading || saudiLedgerQuery.isLoading ? (
          <p className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {isAr ? "جاري تحميل المدفوعات..." : "Loading payments..."}
          </p>
        ) : recordedPayments.length > 0 ? (
          <div className="rounded-lg border border-border overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-muted/40 border-b border-border text-muted-foreground">
                <tr>
                  <th className="py-2 px-3 text-start">تاريخ التحصيل</th>
                  <th className="py-2 px-3 text-start">وسيلة الدفع</th>
                  <th className="py-2 px-3 text-start">المرجع / العملية</th>
                  <th className="py-2 px-3 text-end">المبلغ</th>
                  <th className="py-2 px-3 text-end">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {recordedPayments.map((pmt) => {
                  // Refunds are stored as negative payments: they must not be
                  // shown as a completed collection.
                  const isRefund = moneyToHalalas(pmt.amount) < 0;
                  return (
                  <tr key={pmt.id} className="hover:bg-muted/10">
                    <td className="py-2 px-3 font-mono">
                      {formatSaudiDateTime(pmt.receivedAt || new Date())}
                    </td>
                    <td className="py-2 px-3">
                      <Badge variant="outline" className="font-sans text-[11px]">
                        {(pmt.method as string) === "cash"
                          ? "نقدي (Cash)"
                          : (pmt.method as string) === "debit_card" || (pmt.method as string) === "mada"
                          ? "بطاقة مدى (Mada)"
                          : (pmt.method as string) === "credit_card"
                          ? "بطاقة ائتمانية (Card)"
                          : pmt.method === "online" || pmt.method === "electronic_provider"
                          ? "دفع إلكتروني (E-Pay)"
                          : (pmt.method as string) === "bank_transfer"
                          ? "تحويل بنكي (Transfer)"
                          : (pmt.method as string) === "check"
                          ? "شيك (Check)"
                          : "أخرى (Other)"}
                      </Badge>
                    </td>
                    <td className="py-2 px-3 font-mono text-muted-foreground">
                      {pmt.notes || "—"}
                    </td>
                    <td
                      className={`py-2 px-3 text-end font-mono font-bold tabular-nums ${
                        isRefund ? "text-destructive" : "text-emerald-600"
                      }`}
                    >
                      {formatSar(pmt.amount)}
                    </td>
                    <td className="py-2 px-3 text-end">
                      {isRefund ? (
                        <span className="inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-medium text-red-800 dark:bg-red-950 dark:text-red-300">
                          مستردة (Refund)
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                          مكتملة
                        </span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground bg-muted/20 p-3 rounded-lg border border-dashed border-border text-center">
            لم تسجل أي مدفوعات على هذه الفاتورة حتى الآن.
          </p>
        )}
      </div>

      {/* 7. Credit Notes History Section */}
      {adjustmentsQuery.isError && (
        <div className="no-print flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
          <span>
            {isAr
              ? "تعذّر تحميل الإشعارات الدائنة لهذه الفاتورة."
              : "Couldn't load this invoice's credit notes."}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => void adjustmentsQuery.refetch()}
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      )}
      {adjustmentsQuery.data && adjustmentsQuery.data.length > 0 && (
        <div className="space-y-3 border-t border-border pt-4">
          <div className="flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-purple-600" />
            <h3 className="text-sm font-bold text-foreground">
              الإشعارات الدائنة الصادرة (Credit Notes)
            </h3>
          </div>

          <div className="rounded-lg border border-border overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-muted/40 border-b border-border text-muted-foreground">
                <tr>
                  <th className="py-2 px-3 text-start">رقم الإشعار</th>
                  <th className="py-2 px-3 text-start">التاريخ</th>
                  <th className="py-2 px-3 text-start">السبب والتفاصيل</th>
                  <th className="py-2 px-3 text-end">المبلغ الدائن</th>
                  <th className="py-2 px-3 text-end">المستند</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {adjustmentsQuery.data.map((adj) => (
                  <tr key={adj.id} className="hover:bg-muted/10">
                    <td className="py-2 px-3 font-mono font-semibold text-purple-700 dark:text-purple-400">
                      CN-{adj.id.slice(0, 8).toUpperCase()}
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {formatSaudiDateTime(adj.createdAt || new Date())}
                    </td>
                    <td className="py-2 px-3 text-muted-foreground">
                      {adj.reason || "إشعار دائن ضريبي"}
                    </td>
                    <td className="py-2 px-3 text-end font-mono font-bold tabular-nums text-purple-600">
                      {formatSar(adj.amount)}
                    </td>
                    <td className="py-2 px-3 text-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handleDownloadCreditNotePdf(adj)}
                        className="h-6 px-2 text-[11px] gap-1 text-purple-700 hover:text-purple-800"
                      >
                        <Download className="h-3 w-3" />
                        PDF
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Confirmation Dialog for Issuing Draft Invoice */}
      <ActionConfirmationDialog
        open={isIssueConfirmOpen}
        title={isAr ? "تأكيد إصدار الفاتورة الضريبية" : "Issue this tax invoice?"}
        description={
          isAr
            ? "تنبيه: بعد إصدار الفاتورة، ستصبح كافة البنود والكميات والضرائب المحتسبة مثبتة نهائياً وغير قابلة للتعديل أو الحذف وفقاً لاشتراطات هيئة الزكاة والضريبة والجمارك (ZATCA). هل تؤكد رغبتك في إصدار الفاتورة؟"
            : "Once issued, every line, quantity and VAT amount is locked and can't be edited or deleted, as ZATCA requires. Corrections are made with a credit note."
        }
        confirmLabel={
          isIssuing
            ? isAr
              ? "جاري الإصدار..."
              : "Issuing..."
            : isAr
              ? "نعم، إصدار الفاتورة وقفل البنود"
              : "Issue and lock lines"
        }
        confirmVariant="default"
        isPending={isIssuing}
        onCancel={() => {
          // The request keeps running; closing would hide whether it worked.
          if (isIssuing) return;
          setIsIssueConfirmOpen(false);
        }}
        onConfirm={handleConfirmIssueInvoice}
      />

      {/* Record Payment Dialog */}
      <PaymentDialog
        open={isPaymentOpen}
        onOpenChange={setIsPaymentOpen}
        invoice={{
          id: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          total: invoice.total,
          paidAmount: invoice.paidAmount,
          balanceDue: balanceDueNumber,
          clientName: clientFullName,
        }}
        onPaymentSuccess={() => {
          paymentsQuery.refetch();
          saudiLedgerQuery.refetch();
          onRefresh?.();
        }}
      />

      {/* Issue Credit Note Dialog */}
      <CreditNoteDialog
        open={isCreditNoteOpen}
        onOpenChange={setIsCreditNoteOpen}
        invoice={{
          id: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          total: invoice.total,
          subtotal: invoice.subtotal,
          tax: invoice.tax,
          paidAmount: invoice.paidAmount,
          balanceDue: balanceDueNumber,
          clientName: clientFullName,
          isTaxInclusive: invoice.isTaxInclusive,
          taxCategory: invoice.taxCategory,
          items,
        }}
        onCreditNoteSuccess={() => {
          adjustmentsQuery.refetch();
          onRefresh?.();
        }}
      />

      {/* Scoped CSS for Clean A4 Browser Print */}
      <style jsx global>{`
        @media print {
          @page {
            size: A4 portrait;
            margin: 10mm;
          }
          nav, header, aside, .no-print, [role="navigation"] {
            display: none !important;
          }
          body {
            background: #ffffff !important;
            color: #000000 !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          .saudi-invoice-card {
            border: none !important;
            box-shadow: none !important;
            padding: 0 !important;
            width: 100% !important;
          }
        }
      `}</style>
    </div>
  );
}

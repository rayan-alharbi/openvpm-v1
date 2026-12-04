"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  FileText,
  ChevronDown,
  ChevronRight,
  Send,
  CheckCircle,
  Loader2,
  Plus,
  DollarSign,
  ArrowRightLeft,
  Download,
  Mail,
  Ban,
  CreditCard,
  CalendarClock,
  Pill,
  Undo2,
  Receipt,
  FileCheck,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useCurrencyFormatter } from "@/lib/locale/useCurrency";
import { formatDate as formatLocaleDate, formatDateTime as formatLocaleDateTime, useTranslation } from "@/lib/i18n";
import { Bdi } from "@/lib/i18n/bdi";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/common/empty-state";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import { TableSkeleton } from "@/components/common/loading";
import { TableScroll } from "@/components/common/table-scroll";
import {
  BILLING_ADJUSTMENT_REASON_MAX_LENGTH,
  BILLING_NOTES_MAX_LENGTH,
  BILLING_PAYMENT_AMOUNT_MIN,
  BILLING_UNIT_PRICE_MAX,
  isBillingAmountWithinBalance,
} from "@/lib/billing/policy";
import { isSafeCheckoutRedirectUrl } from "@/lib/checkout-redirect";
import { SaudiInvoiceView } from "@/components/billing/saudi-invoice-view";
import { PaymentDialog } from "@/components/billing/payment-dialog";
import { CreditNoteDialog } from "@/components/billing/credit-note-dialog";

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-info-subtle text-info",
  issued: "bg-info-subtle text-info",
  paid: "bg-success-subtle text-success",
  overdue: "bg-destructive-subtle text-destructive",
  void: "bg-muted text-muted-foreground",
  partial: "bg-warning-subtle text-warning",
  partially_paid: "bg-warning-subtle text-warning",
  credited: "bg-primary/10 text-primary",
  settled: "bg-success-subtle text-success",
  estimate: "bg-primary/10 text-primary",
};

const PAYMENT_METHODS = [
  { label: "Cash", labelAr: "نقدي", value: "cash" },
  { label: "Credit Card", labelAr: "بطاقة ائتمان", value: "credit_card" },
  { label: "Debit Card", labelAr: "بطاقة مدى", value: "debit_card" },
  { label: "Check", labelAr: "شيك", value: "check" },
  { label: "Online", labelAr: "دفع إلكتروني", value: "online" },
  { label: "Other", labelAr: "أخرى", value: "other" },
] as const;

function paymentMethodLabel(method: string | null | undefined, isAr: boolean): string {
  const known = PAYMENT_METHODS.find((m) => m.value === method);
  if (known) return isAr ? known.labelAr : known.label;
  return method ? method.replace(/_/g, " ") : "\u2014";
}

function adjustmentTypeLabel(type: string, isAr: boolean): string {
  if (type === "credit") return isAr ? "إشعار دائن" : "Credit";
  if (type === "write_off") return isAr ? "شطب دين" : "Write-off";
  return type.replace(/_/g, " ");
}

const BILLING_ACTION_REASON_MIN_LENGTH = 5;
const BILLING_ACTION_REASON_MAX_LENGTH = 500;

function canManageBillingRole(role?: string | null): boolean {
  return role === "admin" || role === "front_desk";
}

// `locale` is the UI locale; omitted (PDF exports) it formats in English.
// Arabic uses the Gregorian calendar: plain "ar-SA" (formatRiyadhDateTime)
// rendered Hijri dates with Arabic-Indic digits, including inside PDFs.
function formatBillingDateInput(
  value: Date | string,
  timeZone?: string | null,
  locale?: string
) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number) as [
      number,
      number,
      number,
    ];
    return formatLocaleDate(new Date(Date.UTC(year, month - 1, day)), locale, {
      dateStyle: "short",
      timeZone: "UTC",
    });
  }

  return formatBillingInstantDate(value, timeZone, locale);
}

function formatBillingInstantDate(
  value: Date | string,
  timeZone?: string | null,
  locale?: string
) {
  if (timeZone === "Asia/Riyadh") {
    return formatLocaleDateTime(value, locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Riyadh",
    });
  }

  const options: Intl.DateTimeFormatOptions = {
    dateStyle: "short",
    timeZone: timeZone ?? undefined,
  };

  try {
    return formatLocaleDate(value, locale, options);
  } catch {
    return formatLocaleDate(value, locale, {
      ...options,
      timeZone: undefined,
    });
  }
}

function getDisplayStatus(invoice: {
  status: string;
  paidAmount: string | null;
  adjustedAmount?: string | null;
  total: string | null;
  isEstimate: boolean;
}): { label: string; style: string } {
  if (invoice.isEstimate) {
    return { label: "estimate", style: STATUS_STYLES.estimate };
  }
  const paid = Number(invoice.paidAmount ?? 0);
  const adjusted = Number(invoice.adjustedAmount ?? 0);
  const total = Number(invoice.total ?? 0);
  if (
    total > 0 &&
    adjusted > 0 &&
    adjusted >= total &&
    invoice.status !== "void"
  ) {
    return { label: "credited", style: STATUS_STYLES.credited };
  }
  if (
    total > 0 &&
    adjusted > 0 &&
    paid + adjusted >= total &&
    invoice.status !== "paid" &&
    invoice.status !== "void"
  ) {
    return { label: "settled", style: STATUS_STYLES.settled };
  }
  if (paid + adjusted > 0 && paid + adjusted < total && invoice.status !== "paid") {
    return { label: "partially_paid", style: STATUS_STYLES.partially_paid };
  }
  if (invoice.status === "issued" || invoice.status === "sent") {
    return { label: "issued", style: STATUS_STYLES.issued };
  }
  return {
    label: invoice.status,
    style: STATUS_STYLES[invoice.status] ?? STATUS_STYLES.draft,
  };
}

export default function BillingPage() {
  const router = useRouter();
  const { data: session } = useSession();
  const { t, locale } = useTranslation();
  const isArabic = locale === "ar";
  const formatCurrency = useCurrencyFormatter();
  const canManageBilling = canManageBillingRole(session?.user?.role);
  const canWaiveDispenseCharges = session?.user?.role === "admin";
  const [activeTab, setActiveTab] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [pendingInvoiceVoidId, setPendingInvoiceVoidId] = useState<
    string | null
  >(null);
  const [invoiceVoidReason, setInvoiceVoidReason] = useState("");
  const limit = 25;

  const statusTabs = useMemo(
    () => [
      { label: t.billing.allTab, value: undefined, isEstimate: false as const },
      { label: t.billing.draftTab, value: "draft" as const, isEstimate: false as const },
      { label: t.billing.sentTab, value: "sent" as const, isEstimate: false as const },
      { label: isArabic ? "مدفوع جزئياً" : "Partial", value: "partially_paid" as const, isEstimate: false as const },
      { label: t.billing.paidTab, value: "paid" as const, isEstimate: false as const },
      { label: isArabic ? "إشعار دائن" : "Credited", value: "credited" as const, isEstimate: false as const },
      { label: t.billing.overdueTab, value: "overdue" as const, isEstimate: false as const },
      { label: t.billing.voidTab, value: "void" as const, isEstimate: false as const },
      { label: t.billing.estimatesTab, value: undefined, isEstimate: true as const },
    ],
    [t, isArabic]
  );

  // Deep link: /billing?expand=<invoiceId> opens that invoice's detail (the
  // welcome tour uses this to walk into a real invoice). After mount so the
  // server render stays stable.
  useEffect(() => {
    const expand = new URLSearchParams(window.location.search).get("expand");
    if (expand) setExpandedId(expand);
  }, []);

  const tab = statusTabs[activeTab] ?? statusTabs[0];
  const statusFilter = tab.isEstimate ? undefined : tab.value;
  const isEstimateFilter = tab.isEstimate ? true : false;

  const billingConfig = trpc.billing.getTaxConfig.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  const { data, isLoading, error, refetch } = trpc.billing.listInvoices.useQuery({
    status: statusFilter,
    isEstimate: isEstimateFilter,
    limit,
    offset,
  });
  const arSummary = trpc.billing.arSummary.useQuery(undefined, {
    staleTime: 60 * 1000,
  });
  const listError = billingConfig.error ?? error;
  const isListLoading = billingConfig.isLoading || isLoading;
  const billingConfigMissing =
    !billingConfig.isLoading && !billingConfig.error && !billingConfig.data;
  const verifiedBillingConfig =
    billingConfig.error || !billingConfig.data ? null : billingConfig.data;
  const billingSettingsReady = verifiedBillingConfig !== null;
  const billingTimeZone = verifiedBillingConfig
    ? verifiedBillingConfig.timezone
    : null;
  const invoiceListMissing = !isLoading && !error && !data;
  const billingListMissing = billingConfigMissing || invoiceListMissing;

  const utils = trpc.useUtils();

  // When the last invoice on a later page leaves the list (sent, voided,
  // converted), step back instead of showing the empty state with no way
  // to reach the earlier pages.
  useEffect(() => {
    if (data && data.items.length === 0 && offset > 0) {
      setOffset(Math.max(0, Math.floor(Math.max(0, data.total - 1) / limit) * limit));
    }
  }, [data, offset]);

  const updateStatus = trpc.billing.updateInvoiceStatus.useMutation({
    onSuccess: () => {
      toast.success(isArabic ? "تم تحديث حالة الفاتورة" : "Invoice status updated");
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate();
      utils.billing.arSummary.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const convertEstimate = trpc.billing.convertEstimateToInvoice.useMutation({
    onSuccess: () => {
      toast.success(isArabic ? "تم تحويل عرض السعر إلى فاتورة" : "Estimate converted to invoice");
      utils.billing.listInvoices.invalidate();
      utils.billing.arSummary.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const voidInvoice = trpc.billing.voidInvoice.useMutation({
    onSuccess: () => {
      toast.success(isArabic ? "تم إلغاء الفاتورة" : "Invoice voided");
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate();
      utils.billing.arSummary.invalidate();
      utils.billing.listDispenseChargeQueue.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const handleStatusChange = (
    e: React.MouseEvent,
    id: string,
    status: "sent"
  ) => {
    e.stopPropagation();
    updateStatus.mutate({ id, status });
  };

  const handleConvertEstimate = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    convertEstimate.mutate({ id });
  };

  const handleVoidInvoice = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setInvoiceVoidReason("");
    setPendingInvoiceVoidId(id);
  };

  const closeInvoiceVoidDialog = () => {
    if (voidInvoice.isPending) return;
    setPendingInvoiceVoidId(null);
    setInvoiceVoidReason("");
  };

  const confirmInvoiceVoid = () => {
    const reason = invoiceVoidReason.trim();
    if (
      !pendingInvoiceVoidId ||
      reason.length < BILLING_ACTION_REASON_MIN_LENGTH
    ) {
      return;
    }
    voidInvoice.mutate(
      { id: pendingInvoiceVoidId, reason },
      {
        onSuccess: () => {
          setPendingInvoiceVoidId(null);
          setInvoiceVoidReason("");
        },
      },
    );
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">{t.billing.title}</h2>
          <p className="text-sm text-muted-foreground">
            {t.billing.manageBillingSubtitle}
          </p>
        </div>
        {canManageBilling && (
          <Button asChild>
            <Link href="/billing/new">
              <Plus className="me-1 h-4 w-4" />
              {t.nav.newInvoice}
            </Link>
          </Button>
        )}
      </div>

      <DispenseChargeQueuePanel
        canManage={canManageBilling}
        canWaive={canWaiveDispenseCharges}
        billingTimeZone={billingTimeZone}
        onInvoiceCreated={setExpandedId}
      />

      <WellnessBillingPanel
        billingTimeZone={billingTimeZone}
        settingsReady={billingSettingsReady}
        canManageBilling={canManageBilling}
      />

      {/* Accounts receivable at a glance */}
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <p className="text-sm text-muted-foreground">{t.billing.balanceDue}</p>
          <p className="mt-1 font-heading text-2xl font-semibold tabular-data">
            {arSummary.isError ? (
              "—"
            ) : arSummary.data ? (
              <Bdi>{formatCurrency(arSummary.data.outstanding)}</Bdi>
            ) : (
              "…"
            )}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <p className="text-sm text-muted-foreground">{t.billing.statusOptions.overdue}</p>
          <p
            className={`mt-1 font-heading text-2xl font-semibold tabular-data ${
              arSummary.data && Number(arSummary.data.overdue) > 0
                ? "text-destructive"
                : ""
            }`}
          >
            {arSummary.isError ? (
              "—"
            ) : arSummary.data ? (
              <Bdi>{formatCurrency(arSummary.data.overdue)}</Bdi>
            ) : (
              "…"
            )}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <p className="text-sm text-muted-foreground">{t.billing.paid}</p>
          <p className="mt-1 font-heading text-2xl font-semibold tabular-data">
            {arSummary.isError ? (
              "—"
            ) : arSummary.data ? (
              <Bdi>{formatCurrency(arSummary.data.collectedThisMonth)}</Bdi>
            ) : (
              "…"
            )}
          </p>
        </div>
      </div>

      {/* Status filter tabs */}
      <div className="mt-6 flex items-center gap-1 overflow-x-auto border-b border-border">
        {statusTabs.map((sTab, idx) => (
          <button
            key={sTab.label}
            type="button"
            aria-pressed={activeTab === idx}
            onClick={() => {
              setActiveTab(idx);
              setOffset(0);
            }}
            className={`shrink-0 whitespace-nowrap px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
              activeTab === idx
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {sTab.label}
          </button>
        ))}
      </div>

      {listError || billingListMissing ? (
        <div className="mt-6 flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>
            {listError?.message ??
              (isArabic ? "تعذّر تحميل الفواتير. حاول مرة أخرى." : "Unable to load invoices. Please retry.")}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void Promise.all([
                billingConfig.refetch(),
                refetch(),
                arSummary.refetch(),
              ]);
            }}
          >
            {isArabic ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : isListLoading ? (
        <TableSkeleton rows={8} cols={7} />
      ) : data && verifiedBillingConfig && data.items.length > 0 ? (
        <>
          <TableScroll className="mt-6 rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  <th className="w-8 px-2 py-3" />
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.appointments.client}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.appointments.patient}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.billing.status}
                  </th>
                  <th className="px-4 py-3 text-end font-medium text-muted-foreground">
                    {t.billing.total}
                  </th>
                  <th className="px-4 py-3 text-end font-medium text-muted-foreground">
                    {t.billing.paid}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.billing.dueDate}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.clients.createdHeader}
                  </th>
                  <th className="px-4 py-3 text-end font-medium text-muted-foreground">
                    {t.search.quickActions}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((invoice) => (
                  <InvoiceRow
                    key={invoice.id}
                    invoice={invoice}
                    isExpanded={expandedId === invoice.id}
                    onToggle={() =>
                      setExpandedId(
                        expandedId === invoice.id ? null : invoice.id
                      )
                    }
                    onStatusChange={handleStatusChange}
                    onConvertEstimate={handleConvertEstimate}
                    onVoidInvoice={handleVoidInvoice}
                    practiceName={verifiedBillingConfig.practiceName}
                    sellerDetails={verifiedBillingConfig}
                    billingTimeZone={billingTimeZone}
                    canManageBilling={canManageBilling}
                    isMutating={
                      updateStatus.isPending ||
                      convertEstimate.isPending ||
                      voidInvoice.isPending
                    }
                  />
                ))}
              </tbody>
            </table>
          </TableScroll>

          {/* Pagination */}
          <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
            <p>
              {isArabic
                ? `عرض ${offset + 1}–${Math.min(offset + limit, data.total)} من ${data.total}`
                : `Showing ${offset + 1}–${Math.min(offset + limit, data.total)} of ${data.total}`}
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
              >
                {t.actions.back}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={offset + limit >= data.total}
                onClick={() => setOffset(offset + limit)}
              >
                {t.actions.next}
              </Button>
            </div>
          </div>
        </>
      ) : (
        <EmptyState
          className="mt-6"
          icon={FileText}
          title={
            tab.isEstimate
              ? isArabic
                ? "لا توجد عروض أسعار بعد"
                : "No estimates yet"
              : statusFilter
                ? isArabic
                  ? "لا توجد فواتير بهذه الحالة"
                  : "No invoices with this status"
                : isArabic
                  ? "لا توجد فواتير بعد"
                  : "No invoices yet"
          }
          description={
            tab.isEstimate
              ? isArabic
                ? "أنشئ عرض سعر عندما يحتاج العميل إلى الموافقة قبل تقديم الخدمات."
                : "Create an estimate when a client needs approval before services are performed."
              : statusFilter
                ? isArabic
                  ? "اختر حالة أخرى أو أنشئ فاتورة جديدة."
                  : "Choose another status tab or create a new invoice."
                : isArabic
                  ? "أنشئ الفواتير من الخدمات أو المنتجات أو قوالب العلاج قبل تسجيل المدفوعات."
                  : "Create invoices from services, products, or treatment templates before recording payments."
          }
          action={
            canManageBilling
              ? {
                  label: tab.isEstimate
                    ? isArabic ? "إنشاء عرض سعر" : "Create estimate"
                    : isArabic ? "إنشاء فاتورة" : "Create invoice",
                  onClick: () => router.push("/billing/new"),
                  icon: Plus,
                }
              : undefined
          }
        />
      )}

      <ActionConfirmationDialog
        open={pendingInvoiceVoidId !== null}
        title={isArabic ? "إلغاء الفاتورة؟" : "Void invoice?"}
        description={
          isArabic
            ? "لا يمكن التراجع عن هذا الإجراء. ستعود رسوم الأدوية المصروفة في هذه الفاتورة إلى قائمة عمل الفوترة، ولن يتحرك المخزون مرة أخرى."
            : "This cannot be undone. Any dispensed medication charges on this invoice will return to the billing work queue; inventory will not move again."
        }
        confirmLabel={isArabic ? "إلغاء الفاتورة" : "Void invoice"}
        confirmVariant="destructive"
        isPending={voidInvoice.isPending}
        reason={{
          label: isArabic ? "سبب الإلغاء" : "Reason for voiding",
          value: invoiceVoidReason,
          onChange: setInvoiceVoidReason,
          placeholder: isArabic
            ? "اشرح سبب التصحيح لسجل التدقيق"
            : "Explain the correction for the audit trail",
          minLength: BILLING_ACTION_REASON_MIN_LENGTH,
          maxLength: BILLING_ACTION_REASON_MAX_LENGTH,
        }}
        onCancel={closeInvoiceVoidDialog}
        onConfirm={confirmInvoiceVoid}
      />
    </div>
  );
}

function DispenseChargeQueuePanel({
  canManage,
  canWaive,
  billingTimeZone,
  onInvoiceCreated,
}: {
  canManage: boolean;
  canWaive: boolean;
  billingTimeZone?: string | null;
  onInvoiceCreated: (invoiceId: string) => void;
}) {
  const router = useRouter();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatCurrency = useCurrencyFormatter();
  const utils = trpc.useUtils();
  const [waiveTargetId, setWaiveTargetId] = useState<string | null>(null);
  const [waiveReason, setWaiveReason] = useState("");
  const [legacyReviewTargetId, setLegacyReviewTargetId] = useState<
    string | null
  >(null);
  const pending = trpc.billing.listDispenseChargeQueue.useQuery({
    status: "pending",
    limit: 50,
    offset: 0,
  });
  const waived = trpc.billing.listDispenseChargeQueue.useQuery(
    { status: "waived", limit: 25, offset: 0 },
    { enabled: canWaive },
  );
  const createInvoice = trpc.billing.createDispenseChargeInvoice.useMutation({
    onSuccess: async ({ invoiceId }) => {
      toast.success(
        isAr
          ? "أُضيف صرف الدواء إلى فاتورة مسودة"
          : "Medication dispense added to a draft invoice"
      );
      onInvoiceCreated(invoiceId);
      await Promise.all([
        utils.billing.listDispenseChargeQueue.invalidate(),
        utils.billing.listInvoices.invalidate(),
      ]);
      router.push(`/billing?expand=${invoiceId}`);
    },
    onError: (error) => toast.error(error.message),
  });
  const waiveCharge = trpc.billing.waiveDispenseCharge.useMutation({
    onSuccess: async () => {
      toast.success(
        isAr
          ? "تم الإعفاء من رسوم الدواء مع تسجيل ذلك في سجل التدقيق"
          : "Medication charge waived with an audit record"
      );
      await utils.billing.listDispenseChargeQueue.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });
  const reopenCharge = trpc.billing.reopenDispenseCharge.useMutation({
    onSuccess: async () => {
      toast.success(
        isAr
          ? "أُعيدت رسوم الدواء إلى قائمة العمل"
          : "Medication charge returned to the work queue"
      );
      await utils.billing.listDispenseChargeQueue.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });
  const isMutating =
    createInvoice.isPending || waiveCharge.isPending || reopenCharge.isPending;

  function openWaiveDialog(id: string) {
    setWaiveReason("");
    setWaiveTargetId(id);
  }

  function closeWaiveDialog() {
    if (waiveCharge.isPending) return;
    setWaiveTargetId(null);
    setWaiveReason("");
  }

  function confirmWaive() {
    const reason = waiveReason.trim();
    if (!waiveTargetId || reason.length < BILLING_ACTION_REASON_MIN_LENGTH) {
      return;
    }
    waiveCharge.mutate(
      { id: waiveTargetId, reason },
      {
        onSuccess: () => {
          setWaiveTargetId(null);
          setWaiveReason("");
        },
      },
    );
  }

  function createDraftForDispense(item: { id: string; legacyReview: boolean }) {
    if (item.legacyReview) {
      setLegacyReviewTargetId(item.id);
      return;
    }
    createInvoice.mutate({
      id: item.id,
      acknowledgeLegacyReview: false,
    });
  }

  function closeLegacyReviewDialog() {
    if (createInvoice.isPending) return;
    setLegacyReviewTargetId(null);
  }

  function confirmLegacyReview() {
    if (!legacyReviewTargetId) return;
    createInvoice.mutate(
      {
        id: legacyReviewTargetId,
        acknowledgeLegacyReview: true,
      },
      { onSuccess: () => setLegacyReviewTargetId(null) },
    );
  }

  return (
    <section className="mt-6 rounded-lg border border-border bg-card">
      <div className="flex items-start justify-between gap-4 border-b border-border p-4">
        <div>
          <div className="flex items-center gap-2">
            <Pill className="h-4 w-4 text-primary" />
            <h3 className="font-heading font-semibold">
              {locale === "ar" ? "صرف الأدوية غير المفوتر" : "Unbilled medication dispenses"}
            </h3>
            {pending.data ? (
              <Badge
                variant={pending.data.total > 0 ? "destructive" : "secondary"}
              >
                {pending.data.total}
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {locale === "ar"
              ? "تبقى جميع الأدوية المصروفة من المخزون هنا حتى يتم تضمينها في فاتورة مسودة أو توثيق سبب الإعفاء. تم خصم الكميات من المخزون مسبقاً."
              : "Every clinic-stock medication dispense stays here until added to a draft invoice or documented with a no-charge reason. Inventory has already been deducted and will not move again."}
          </p>
        </div>
      </div>
      {pending.isError ? (
        <div className="flex flex-wrap items-center gap-3 p-4 text-sm text-destructive">
          <span>
            {isAr ? "تعذّر تحميل أدوية الفوترة المعلقة." : "Unable to load medication billing work."}{" "}
            {pending.error.message}
          </span>
          <Button size="sm" variant="outline" onClick={() => void pending.refetch()}>
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : pending.isLoading ? (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {isAr ? "جاري تحميل أدوية الفوترة..." : "Loading medication billing work..."}
        </div>
      ) : pending.data && pending.data.items.length > 0 ? (
        <div className="divide-y divide-border">
          {pending.data.items.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{item.description}</p>
                  {item.legacyReview ? (
                    <Badge variant="outline">{isAr ? "مراجعة سجل قديم" : "Legacy review"}</Badge>
                  ) : null}
                </div>
                <p className="text-sm text-muted-foreground">
                  {item.patientName} · {item.clientFirstName}{" "}
                  {item.clientLastName} · {isAr ? "الكمية" : "Qty"} {item.quantity}{" "}
                  {isAr ? "بسعر" : "at"} <Bdi>{formatCurrency(item.unitPrice)}</Bdi> ·{" "}
                  {isAr ? "صُرف في" : "dispensed"}{" "}
                  {formatBillingInstantDate(item.createdAt, billingTimeZone, locale)}
                  {item.appointmentId ? (
                    <>
                      {" "}·{" "}
                      <Link
                        href={`/encounters/${item.appointmentId}#charge-capture`}
                        className="underline underline-offset-2"
                      >
                        {isAr ? "فتح الزيارة" : "Open visit"}
                      </Link>
                    </>
                  ) : (
                    <> · {isAr ? "إعادة صرف مستقلة" : "Standalone refill"}</>
                  )}
                </p>
              </div>
              {canManage ? (
                <div className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    disabled={isMutating}
                    onClick={() => createDraftForDispense(item)}
                  >
                    {item.legacyReview
                      ? isAr ? "مراجعة وإنشاء" : "Review & create"
                      : isAr ? "إنشاء مسودة" : "Create draft"}
                  </Button>
                  {canWaive ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isMutating}
                      onClick={() => openWaiveDialog(item.id)}
                    >
                      {isAr ? "إعفاء" : "Waive"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <CheckCircle className="h-4 w-4 text-green-600" />
          {isAr
            ? "لا توجد أدوية مصروفة من مخزون العيادة بانتظار الفوترة."
            : "No clinic-stock dispenses are waiting for billing."}
        </div>
      )}
      {canWaive && waived.data && waived.data.items.length > 0 ? (
        <details className="border-t border-border p-4">
          <summary className="cursor-pointer text-sm font-medium">
            {isAr ? "المعفاة مؤخراً" : "Recently waived"} ({waived.data.total})
          </summary>
          <div className="mt-3 space-y-3">
            {waived.data.items.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <div>
                  <p className="font-medium">{item.description}</p>
                  <p className="text-muted-foreground">
                    {item.patientName} · {item.resolutionReason}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isMutating}
                  onClick={() => reopenCharge.mutate({ id: item.id })}
                >
                  <Undo2 className="me-1 h-3.5 w-3.5" />
                  {isAr ? "إعادة فتح" : "Reopen"}
                </Button>
              </div>
            ))}
          </div>
        </details>
      ) : null}
      <ActionConfirmationDialog
        open={legacyReviewTargetId !== null}
        title={isAr ? "مراجعة صرف قديم" : "Review legacy dispense"}
        description={
          isAr
            ? "هذا الصرف أقدم من سجل الفوترة. تحقق من أنه لم يُفوتر سابقاً قبل إنشاء فاتورة مسودة."
            : "This dispense predates the billing ledger. Verify it was not already billed before creating a draft invoice."
        }
        confirmLabel={isAr ? "تم التحقق — إنشاء مسودة" : "Verified — create draft"}
        isPending={createInvoice.isPending}
        onCancel={closeLegacyReviewDialog}
        onConfirm={confirmLegacyReview}
      />

      <ActionConfirmationDialog
        open={waiveTargetId !== null}
        title={isAr ? "الإعفاء من رسوم الدواء؟" : "Waive medication charge?"}
        description={
          isAr
            ? "لن تُنشأ فاتورة. يبقى المخزون مخصوماً، ويُحفظ السبب في سجل التدقيق ليتمكن المدير من مراجعة الرسوم أو إعادة فتحها لاحقاً."
            : "No invoice will be created. Inventory remains deducted, and the reason is saved to the audit trail so an admin can review or reopen this charge later."
        }
        confirmLabel={isAr ? "إعفاء من الرسوم" : "Waive charge"}
        confirmVariant="destructive"
        isPending={waiveCharge.isPending}
        reason={{
          label: isAr ? "سبب عدم الاحتساب" : "Reason for no charge",
          value: waiveReason,
          onChange: setWaiveReason,
          placeholder: isAr
            ? "اشرح لماذا لا يجب فوترة هذا الصرف"
            : "Explain why this dispense should not be billed",
          minLength: BILLING_ACTION_REASON_MIN_LENGTH,
          maxLength: BILLING_ACTION_REASON_MAX_LENGTH,
        }}
        onCancel={closeWaiveDialog}
        onConfirm={confirmWaive}
      />

    </section>
  );
}

function WellnessBillingPanel({
  billingTimeZone,
  settingsReady,
  canManageBilling,
}: {
  billingTimeZone?: string | null;
  settingsReady: boolean;
  canManageBilling: boolean;
}) {
  const formatCurrency = useCurrencyFormatter();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const dueQuery = trpc.wellness.listDue.useQuery(undefined, {
    enabled: settingsReady,
    refetchOnWindowFocus: false,
  });
  const dueMembershipsMissing =
    settingsReady && !dueQuery.isLoading && !dueQuery.error && !dueQuery.data;
  const dueMembershipsUnavailable =
    !!dueQuery.error || dueMembershipsMissing;
  const verifiedDueMemberships =
    dueQuery.isLoading || dueMembershipsUnavailable || !dueQuery.data
      ? null
      : dueQuery.data;
  const dueMemberships = verifiedDueMemberships ?? [];
  // Summed in whole halalas/cents so many memberships never drift by a cent.
  const totalDue = verifiedDueMemberships
    ? verifiedDueMemberships.reduce(
        (sum, row) => sum + Math.round(Number(row.price ?? 0) * 100),
        0
      ) / 100
    : 0;

  const generateInvoices = trpc.wellness.generateDueInvoices.useMutation({
    onSuccess: (result) => {
      const label = result.generated === 1 ? "invoice" : "invoices";
      toast.success(
        isAr
          ? `تم إنشاء ${result.generated} من فواتير العافية`
          : `${result.generated} wellness ${label} generated`
      );
      utils.wellness.listDue.invalidate();
      utils.billing.listInvoices.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  if (
    !settingsReady ||
    (!dueQuery.isLoading &&
      !dueQuery.error &&
      !dueMembershipsMissing &&
      dueMemberships.length === 0)
  ) {
    return null;
  }

  return (
    <div
      className={`mt-6 rounded-lg border ${
        dueMembershipsUnavailable
          ? "border-destructive bg-destructive/5"
          : "border-border bg-card"
      }`}
    >
      <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <CalendarClock className="mt-0.5 h-5 w-5 text-primary" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-medium">
                {isAr ? "فواتير باقات العافية المستحقة" : "Wellness invoices due"}
              </h3>
              <Badge variant="secondary">{isAr ? "جدول الفواتير" : "Invoice schedule"}</Badge>
            </div>
            <p
              className={`text-sm ${
                dueMembershipsUnavailable
                  ? "text-destructive"
                  : "text-muted-foreground"
              }`}
            >
              {dueQuery.isLoading
                ? isAr
                  ? "جاري التحقق من الاشتراكات المستحقة..."
                  : "Checking due memberships..."
                : dueQuery.error
                ? dueQuery.error.message
                : dueMembershipsMissing
                ? isAr
                  ? "تعذّر تحميل اشتراكات العافية المستحقة. حاول مرة أخرى."
                  : "Unable to load due wellness memberships. Please retry."
                : isAr
                ? `${dueMemberships.length} فاتورة مجدولة مستحقة، بقيمة ${formatCurrency(totalDue)} قبل الضريبة`
                : `${dueMemberships.length} scheduled invoice${
                    dueMemberships.length === 1 ? "" : "s"
                  } due, ${formatCurrency(totalDue)} before tax`}
            </p>
            {!dueMembershipsUnavailable && !dueQuery.isLoading && (
              <p className="mt-1 text-xs text-muted-foreground">
                {isAr
                  ? "ينشئ OpenVPM فاتورة لكل تاريخ فوترة، ويبقى تحصيل الدفعة لكل فاتورة على الموظفين."
                  : "OpenVPM generates invoices for each billing date; staff still collect payment on each invoice."}
              </p>
            )}
          </div>
        </div>
        {canManageBilling && (
          <Button
            size="sm"
            disabled={
              dueQuery.isLoading ||
              dueMembershipsUnavailable ||
              dueMemberships.length === 0 ||
              generateInvoices.isPending
            }
            onClick={() =>
              generateInvoices.mutate({
                enrollmentIds: dueMemberships.map((row) => row.enrollmentId),
              })
            }
          >
            {generateInvoices.isPending ? (
              <Loader2 className="me-2 h-4 w-4 animate-spin" />
            ) : (
              <FileText className="me-2 h-4 w-4" />
            )}
            {isAr ? "إنشاء الفواتير" : "Generate invoices"}
          </Button>
        )}
      </div>
      {dueMemberships.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/40">
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {isAr ? "العميل" : "Client"}
                </th>
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {isAr ? "المريض" : "Patient"}
                </th>
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {isAr ? "الباقة" : "Plan"}
                </th>
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {isAr ? "الاستحقاق" : "Due"}
                </th>
                <th className="px-4 py-3 text-end font-medium text-muted-foreground">
                  {isAr ? "المبلغ" : "Amount"}
                </th>
              </tr>
            </thead>
            <tbody>
              {dueMemberships.map((row) => (
                <tr
                  key={row.enrollmentId}
                  className="border-b border-border last:border-0"
                >
                  <td className="px-4 py-3 font-medium">
                    {row.clientFirstName} {row.clientLastName}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {row.patientName || "\u2014"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {row.planName}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {formatBillingDateInput(
                      row.nextBillingDate,
                      billingTimeZone,
                      locale
                    )}
                  </td>
                  <td className="px-4 py-3 text-end tabular-nums">
                    <Bdi>{formatCurrency(row.price)}</Bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function InvoiceRow({
  invoice,
  isExpanded,
  onToggle,
  onStatusChange,
  onConvertEstimate,
  onVoidInvoice,
  practiceName,
  sellerDetails,
  billingTimeZone,
  canManageBilling,
  isMutating,
}: {
  invoice: {
    id: string;
    status: string;
    subtotal: string | null;
    tax: string | null;
    total: string | null;
    paidAmount: string | null;
    adjustedAmount?: string | null;
    dueDate: string | null;
    createdAt: Date | string | null;
    isEstimate: boolean;
    appointmentId: string | null;
    clientFirstName: string | null;
    clientLastName: string | null;
    patientName: string | null;
  };
  isExpanded: boolean;
  onToggle: () => void;
  onStatusChange: (
    e: React.MouseEvent,
    id: string,
    status: "sent"
  ) => void;
  onConvertEstimate: (e: React.MouseEvent, id: string) => void;
  onVoidInvoice: (e: React.MouseEvent, id: string) => void;
  practiceName: string;
  sellerDetails?: {
    vatNumber: string | null;
    address: string | null;
    phone: string | null;
  };
  billingTimeZone?: string | null;
  canManageBilling: boolean;
  isMutating: boolean;
}) {
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const formatCurrency = useCurrencyFormatter();
  const [viewMode, setViewMode] = useState<"saudi" | "standard">("saudi");

  // PDF generation is a lazy import plus jsPDF work; a failure used to be an
  // unhandled rejection with no feedback at all.
  const downloadInvoicePdf = async (kind: "estimate" | "invoice") => {
    const d = detail.data;
    if (!d) return;
    try {
      const clientName = [d.clientFirstName, d.clientLastName]
        .filter(Boolean)
        .join(" ");
      const { generateInvoicePdf, ensurePdfFonts } = await import("@/lib/pdf");
      await ensurePdfFonts();
      generateInvoicePdf({
        practiceName,
        clientName,
        clientEmail: d.clientEmail ?? undefined,
        patientName: d.patientName ?? undefined,
        invoiceDate: d.createdAt
          ? formatBillingInstantDate(
              d.createdAt,
              billingTimeZone
            )
          : formatBillingInstantDate(
              new Date(),
              billingTimeZone
            ),
        dueDate: d.dueDate
          ? formatBillingDateInput(
              d.dueDate,
              billingTimeZone
            )
          : undefined,
        status: kind === "estimate" ? "estimate" : d.status,
        items: d.items.map((item) => ({
          description: item.description ?? "",
          quantity: Number(item.quantity ?? 1),
          unitPrice: formatCurrency(item.unitPrice),
          total: formatCurrency(item.total),
        })),
        subtotal: formatCurrency(d.subtotal),
        tax: formatCurrency(d.tax),
        total: formatCurrency(d.total),
        paidAmount: formatCurrency(d.paidAmount),
        adjustedAmount: formatCurrency(d.adjustedAmount),
        balanceDue: formatCurrency(d.balanceDue),
      }).save(`${kind}-${clientName || "unknown"}.pdf`);
    } catch (err) {
      console.error("Failed to generate invoice PDF:", err);
      toast.error(isAr ? "تعذّر إنشاء ملف PDF. حاول مرة أخرى." : "Couldn't create the PDF. Please try again.");
    }
  };
  const detail = trpc.billing.getInvoice.useQuery(
    { id: invoice.id },
    { enabled: isExpanded }
  );

  const displayStatus = getDisplayStatus(invoice);
  const adjustedAmount = Number(invoice.adjustedAmount ?? 0);

  const getDisplayStatusLabel = (statusKey: string, isEstimate: boolean) => {
    if (isEstimate) return t.billing.estimatesTab;
    if (statusKey === "settled") return t.billing.paid;
    const isAr = locale === "ar";
    if (statusKey === "partial" || statusKey === "partially_paid") return isAr ? "مدفوع جزئياً" : "Partially paid";
    if (statusKey === "credited") return isAr ? "إشعار دائن" : "Credited";
    if (statusKey === "issued" || statusKey === "sent") return isAr ? "صادرة" : "Issued";
    if (statusKey === "draft") return isAr ? "مسودة" : "Draft";
    if (statusKey === "paid") return isAr ? "مدفوعة بالكامل" : "Paid";
    if (statusKey === "overdue") return isAr ? "متأخرة" : "Overdue";
    if (statusKey === "void") return isAr ? "ملغاة" : "Void";
    return statusKey;
  };

  return (
    <>
      <tr
        onClick={onToggle}
        onKeyDown={(e) => {
          // Keyboard users can open the row too; keys pressed on the action
          // buttons inside the row keep their own behavior.
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        tabIndex={0}
        aria-expanded={isExpanded}
        className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/30 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <td className="px-2 py-3 text-muted-foreground">
          {isExpanded ? (
            <ChevronDown className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4 rtl:rotate-180" />
          )}
        </td>
        <td className="px-4 py-3 font-medium">
          {invoice.clientFirstName} {invoice.clientLastName}
        </td>
        <td className="px-4 py-3 text-muted-foreground">
          {invoice.patientName || "\u2014"}
        </td>
        <td className="px-4 py-3">
          <span
            className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${displayStatus.style}`}
          >
            {getDisplayStatusLabel(displayStatus.label, invoice.isEstimate)}
          </span>
        </td>
        <td className="px-4 py-3 text-end tabular-nums">
          <Bdi>{formatCurrency(invoice.total)}</Bdi>
        </td>
        <td className="px-4 py-3 text-end tabular-nums">
          <span><Bdi>{formatCurrency(invoice.paidAmount)}</Bdi></span>
          {adjustedAmount > 0 && (
            <span className="block text-xs text-muted-foreground">
              {isAr ? "تسوية" : "Adj"} <Bdi>{formatCurrency(adjustedAmount)}</Bdi>
            </span>
          )}
        </td>
        <td className="px-4 py-3 text-muted-foreground">
          {invoice.dueDate
            ? formatBillingDateInput(invoice.dueDate, billingTimeZone, locale)
            : "\u2014"}
        </td>
        <td className="px-4 py-3 text-muted-foreground">
          {invoice.createdAt
            ? formatBillingInstantDate(invoice.createdAt, billingTimeZone, locale)
            : "\u2014"}
        </td>
        <td className="px-4 py-3 text-end">
          <div className="flex items-center justify-end gap-1">
            {canManageBilling && invoice.isEstimate && (
              <Button
                variant="ghost"
                size="sm"
                disabled={isMutating}
                onClick={(e) => onConvertEstimate(e, invoice.id)}
                title={isAr ? "تحويل إلى فاتورة" : "Convert to Invoice"}
                aria-label={isAr ? "تحويل إلى فاتورة" : "Convert to Invoice"}
              >
                <ArrowRightLeft className="h-3.5 w-3.5" />
              </Button>
            )}
            {canManageBilling &&
              !invoice.isEstimate &&
              invoice.status === "draft" && (
              <Button
                variant="ghost"
                size="sm"
                disabled={isMutating}
                onClick={(e) => onStatusChange(e, invoice.id, "sent")}
                title={isAr ? "تعليم كمرسلة" : "Mark as Sent"}
                aria-label={isAr ? "تعليم كمرسلة" : "Mark as Sent"}
              >
                <Send className="h-3.5 w-3.5" />
              </Button>
            )}
            {canManageBilling &&
              !invoice.isEstimate &&
              (invoice.status === "sent" || invoice.status === "overdue") && (
                <>
                  {invoice.status === "sent" ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isMutating}
                      onClick={(e) => onStatusChange(e, invoice.id, "sent")}
                      title={isAr ? "تعليم كمرسلة" : "Mark as Sent"}
                      aria-label={isAr ? "تعليم كمرسلة" : "Mark as Sent"}
                    >
                      <Send className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </>
              )}
            {canManageBilling &&
              invoice.status !== "paid" &&
              invoice.status !== "void" && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isMutating}
                  onClick={(e) => onVoidInvoice(e, invoice.id)}
                  title={isAr ? "إلغاء الفاتورة" : "Void Invoice"}
                  aria-label={isAr ? "إلغاء الفاتورة" : "Void Invoice"}
                >
                  <Ban className="h-3.5 w-3.5" />
                </Button>
              )}
          </div>
        </td>
      </tr>
      {isExpanded && (
        <tr className="border-b border-border last:border-0">
          <td colSpan={9} className="bg-muted/20 px-8 py-4" data-tour="invoice-detail">
            {detail.isLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {isAr ? "جاري تحميل تفاصيل الفاتورة..." : "Loading invoice details..."}
              </div>
            ) : detail.data ? (
              <div className="space-y-4">
                {detail.data.appointmentId ? (
                  <Button variant="outline" size="sm" asChild>
                    <Link
                      href={`/encounters/${encodeURIComponent(detail.data.appointmentId)}#charge-capture`}
                    >
                      {isAr ? "العودة إلى الزيارة" : "Back to visit"}
                    </Link>
                  </Button>
                ) : null}

                {/* Estimate Approval Card */}
                {invoice.isEstimate && (
                  <div className="flex items-center justify-between rounded-lg border border-purple-200 bg-purple-50 p-4 dark:border-purple-900 dark:bg-purple-950/30">
                    <div className="flex items-center gap-2">
                      <FileText className="h-5 w-5 text-purple-600 dark:text-purple-400" />
                      <span className="text-sm font-medium text-purple-800 dark:text-purple-300">
                        {isAr ? "هذا عرض سعر" : "This is an estimate"}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          void downloadInvoicePdf("estimate");
                        }}
                      >
                        <Download className="me-1 h-3.5 w-3.5" />
                        {isAr ? "عرض على العميل" : "Present to Client"}
                      </Button>
                      {canManageBilling && (
                        <Button
                          size="sm"
                          disabled={isMutating}
                          onClick={(e) => onConvertEstimate(e, invoice.id)}
                        >
                          <CheckCircle className="me-1 h-3.5 w-3.5" />
                          {isAr ? "موافقة وتحويل" : <>Approve &amp; Convert</>}
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                {/* View Mode Switcher for Invoices */}
                {!invoice.isEstimate && (
                  <div className="flex items-center justify-between border-b border-border pb-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-muted-foreground">
                        {locale === "ar" ? "طريقة العرض:" : "View Mode:"}
                      </span>
                      <Button
                        type="button"
                        variant={viewMode === "saudi" ? "default" : "outline"}
                        aria-pressed={viewMode === "saudi"}
                        size="sm"
                        className="h-7 text-xs gap-1"
                        onClick={() => setViewMode("saudi")}
                      >
                        <Receipt className="h-3.5 w-3.5" />
                        {locale === "ar" ? "الفاتورة الضريبية السعودية (ZATCA)" : "Saudi Tax Invoice (ZATCA)"}
                      </Button>
                      <Button
                        type="button"
                        variant={viewMode === "standard" ? "default" : "outline"}
                        aria-pressed={viewMode === "standard"}
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => setViewMode("standard")}
                      >
                        {locale === "ar" ? "العرض المبسط" : "Standard View"}
                      </Button>
                    </div>
                  </div>
                )}

                {!invoice.isEstimate && viewMode === "saudi" ? (
                  <SaudiInvoiceView
                    invoice={detail.data}
                    practiceName={practiceName}
                    practiceVatNumber={sellerDetails?.vatNumber ?? undefined}
                    practiceAddress={sellerDetails?.address ?? undefined}
                    practicePhone={sellerDetails?.phone ?? undefined}
                    canManageBilling={canManageBilling}
                    onRefresh={() => {
                      detail.refetch();
                      utils.billing.listInvoices.invalidate();
                    }}
                  />
                ) : (
                  <>
                    <div className="flex items-center gap-6 text-sm">
                      <span className="text-muted-foreground">
                        {isAr ? "العميل:" : "Client:"}{" "}
                        <span className="text-foreground font-medium">
                          {detail.data.clientFirstName}{" "}
                          {detail.data.clientLastName}
                        </span>
                      </span>
                      {detail.data.clientEmail && (
                        <span className="text-muted-foreground">
                          {detail.data.clientEmail}
                        </span>
                      )}
                    </div>
                    {detail.data.items.length > 0 ? (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border">
                            <th className="py-2 text-start font-medium text-muted-foreground">
                              {t.billing.description}
                            </th>
                            <th className="py-2 text-start font-medium text-muted-foreground">
                              {t.billing.item}
                            </th>
                            <th className="py-2 text-end font-medium text-muted-foreground">
                              {t.billing.qty}
                            </th>
                            <th className="py-2 text-end font-medium text-muted-foreground">
                              {t.billing.unitPrice}
                            </th>
                            <th className="py-2 text-end font-medium text-muted-foreground">
                              {t.billing.lineTotal}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.data.items.map((item) => (
                            <tr
                              key={item.id}
                              className="border-b border-border/50 last:border-0"
                            >
                              <td className="py-2">{item.description}</td>
                              <td className="py-2 capitalize text-muted-foreground">
                                {item.itemType} ·{" "}
                                {item.taxable
                                  ? isAr
                                    ? "خاضع للضريبة"
                                    : "Taxable"
                                  : isAr
                                    ? "غير خاضع للضريبة"
                                    : "Not taxable"}
                              </td>
                              <td className="py-2 text-end tabular-nums">
                                {item.quantity}
                              </td>
                              <td className="py-2 text-end tabular-nums">
                                <Bdi>{formatCurrency(item.unitPrice)}</Bdi>
                              </td>
                              <td className="py-2 text-end tabular-nums">
                                <Bdi>{formatCurrency(item.total)}</Bdi>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="border-t border-border">
                            <td colSpan={4} className="py-2 text-end font-medium">
                              {t.billing.subtotal}
                            </td>
                            <td className="py-2 text-end tabular-nums">
                              {formatCurrency(detail.data.subtotal)}
                            </td>
                          </tr>
                          <tr>
                            <td colSpan={4} className="py-1 text-end text-muted-foreground">
                              {t.billing.tax}
                            </td>
                            <td className="py-1 text-end tabular-nums text-muted-foreground">
                              {formatCurrency(detail.data.tax)}
                            </td>
                          </tr>
                          <tr className="font-semibold">
                            <td colSpan={4} className="py-2 text-end">
                              {t.billing.total}
                            </td>
                            <td className="py-2 text-end tabular-nums">
                              {formatCurrency(detail.data.total)}
                            </td>
                          </tr>
                        </tfoot>
                        </table>
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {isAr ? "لا توجد بنود في هذه الفاتورة." : "No line items on this invoice."}
                      </p>
                    )}

                    {/* Balance Summary */}
                    {!invoice.isEstimate && (
                      <div className="flex items-center justify-between rounded-lg border border-border bg-background p-3 text-sm">
                        <div className="flex items-center gap-6">
                          <span>
                            {isAr ? "الإجمالي:" : "Total:"}{" "}
                            <span className="font-semibold">
                              {formatCurrency(detail.data.total)}
                            </span>
                          </span>
                          <span>
                            {isAr ? "المدفوع:" : "Paid:"}{" "}
                            <span className="font-semibold text-green-600">
                              {formatCurrency(detail.data.paidAmount)}
                            </span>
                          </span>
                          {Number(detail.data.adjustedAmount ?? 0) > 0 && (
                            <span>
                              {isAr ? "التسويات:" : "Adjusted:"}{" "}
                              <span className="font-semibold text-teal-600">
                                {formatCurrency(detail.data.adjustedAmount)}
                              </span>
                            </span>
                          )}
                          <span>
                            {isAr ? "الرصيد:" : "Balance:"}{" "}
                            <span className="font-semibold text-red-600">
                              {formatCurrency(detail.data.balanceDue)}
                            </span>
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              void downloadInvoicePdf("invoice");
                            }}
                          >
                            <Download className="me-1 h-3.5 w-3.5" />
                            {isAr ? "تنزيل PDF" : "Download PDF"}
                          </Button>
                          {canManageBilling &&
                            (invoice.status === "sent" ||
                          invoice.status === "overdue") && (
                            <EmailInvoiceButton invoiceId={invoice.id} />
                          )}
                        </div>
                      </div>
                    )}

                    {/* Payment History & Record Payment */}
                    {!invoice.isEstimate && (
                      <PaymentSection
                        invoiceId={invoice.id}
                        invoicePaidAmount={detail.data.paidAmount}
                        invoiceAdjustedAmount={detail.data.adjustedAmount}
                        invoiceBalanceDue={detail.data.balanceDue}
                        invoiceDueDate={detail.data.dueDate}
                        invoiceStatus={invoice.status}
                        billingTimeZone={billingTimeZone}
                        canManageBilling={canManageBilling}
                      />
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3 text-sm text-destructive">
                <span>
                  {detail.error?.message ??
                    (isAr ? "تعذّر تحميل تفاصيل الفاتورة." : "Failed to load invoice details.")}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void detail.refetch()}
                >
                  {isAr ? "إعادة المحاولة" : "Retry"}
                </Button>
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

function EmailInvoiceButton({ invoiceId }: { invoiceId: string }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const sendInvoiceEmail = trpc.notifications.sendInvoiceEmail.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "تم إرسال الفاتورة بالبريد الإلكتروني" : "Invoice emailed");
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={sendInvoiceEmail.isPending}
      onClick={(e) => {
        e.stopPropagation();
        sendInvoiceEmail.mutate({ invoiceId });
      }}
    >
      {sendInvoiceEmail.isPending ? (
        <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />
      ) : (
        <Mail className="me-1 h-3.5 w-3.5" />
      )}
      {isAr ? "إرسال الفاتورة بالبريد" : "Email Invoice"}
    </Button>
  );
}

function PaymentSection({
  invoiceId,
  invoicePaidAmount,
  invoiceAdjustedAmount,
  invoiceBalanceDue,
  invoiceDueDate,
  invoiceStatus,
  billingTimeZone,
  canManageBilling,
}: {
  invoiceId: string;
  invoicePaidAmount: string | null;
  invoiceAdjustedAmount: string | null;
  invoiceBalanceDue: string | null;
  invoiceDueDate: string | null;
  invoiceStatus: string;
  billingTimeZone?: string | null;
  canManageBilling: boolean;
}) {
  const formatCurrency = useCurrencyFormatter();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [showAdjustmentForm, setShowAdjustmentForm] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<string>("cash");
  const [paymentNotes, setPaymentNotes] = useState("");
  const [adjustmentType, setAdjustmentType] = useState<"credit" | "write_off">(
    "credit"
  );
  const [adjustmentAmount, setAdjustmentAmount] = useState("");
  const [adjustmentReason, setAdjustmentReason] = useState("");
  const [refundTarget, setRefundTarget] = useState<{
    paymentId: string;
    amount: string;
  } | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [refundDueDate, setRefundDueDate] = useState("");
  const paymentOperationId = useRef<string | null>(null);
  const adjustmentOperationId = useRef<string | null>(null);

  const utils = trpc.useUtils();

  const paymentsQuery = trpc.billing.listPayments.useQuery({ invoiceId });
  const adjustmentsQuery = trpc.billing.listAdjustments.useQuery({ invoiceId });
  const cardPaymentStatus = trpc.billing.cardPaymentStatus.useQuery(undefined, {
    enabled: canManageBilling,
    staleTime: 60_000,
  });

  const recordPayment = trpc.billing.recordPayment.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "تم تسجيل الدفعة" : "Payment recorded");
      utils.billing.listPayments.invalidate({ invoiceId });
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate({ id: invoiceId });
      utils.billing.arSummary.invalidate();
      setShowPaymentForm(false);
      setPaymentAmount("");
      setPaymentMethod("cash");
      setPaymentNotes("");
      paymentOperationId.current = null;
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const applyAdjustment = trpc.billing.applyInvoiceAdjustment.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "تم تطبيق التسوية على الفاتورة" : "Invoice adjustment applied");
      utils.billing.listAdjustments.invalidate({ invoiceId });
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate({ id: invoiceId });
      utils.billing.arSummary.invalidate();
      setShowAdjustmentForm(false);
      setAdjustmentType("credit");
      setAdjustmentAmount("");
      setAdjustmentReason("");
      adjustmentOperationId.current = null;
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const cardCheckout = trpc.billing.createCardPaymentCheckout.useMutation({
    onSuccess: ({ url }) => {
      if (!isSafeCheckoutRedirectUrl(url)) {
        toast.error(
          isAr
            ? "الدفع بالبطاقة غير متاح حالياً. حاول مرة أخرى."
            : "Card checkout is unavailable. Please try again."
        );
        return;
      }
      window.location.href = url;
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const refundPayment = trpc.billing.refundPayment.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "تم استرداد الدفعة" : "Payment refunded");
      setRefundTarget(null);
      setRefundReason("");
      setRefundDueDate("");
      utils.billing.listPayments.invalidate({ invoiceId });
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate({ id: invoiceId });
      utils.billing.arSummary.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });
  const { data: paymentSession } = useSession();
  const canRefund = paymentSession?.user?.role === "admin";

  const remaining = Math.max(0, Number(invoiceBalanceDue ?? 0));
  const amountInputMax = Math.min(remaining, BILLING_UNIT_PRICE_MAX);
  const canCollect =
    canManageBilling &&
    (invoiceStatus === "sent" || invoiceStatus === "overdue") &&
    remaining > 0;
  const cardPaymentStatusMissing =
    canManageBilling &&
    !cardPaymentStatus.isLoading &&
    !cardPaymentStatus.error &&
    !cardPaymentStatus.data;
  const verifiedCardPaymentStatus =
    cardPaymentStatus.isLoading ||
    cardPaymentStatus.error ||
    cardPaymentStatusMissing ||
    !cardPaymentStatus.data
      ? null
      : cardPaymentStatus.data;
  const cardPaymentsEnabled = verifiedCardPaymentStatus
    ? verifiedCardPaymentStatus.enabled === true
    : false;
  const cardPaymentsUnavailable =
    cardPaymentStatus.isError ||
    cardPaymentStatusMissing ||
    (verifiedCardPaymentStatus ? !verifiedCardPaymentStatus.enabled : false);
  const canRecordPayment =
    canManageBilling &&
    isBillingAmountWithinBalance(paymentAmount, invoiceBalanceDue) &&
    paymentNotes.trim().length <= BILLING_NOTES_MAX_LENGTH &&
    !recordPayment.isPending;
  const canApplyAdjustment =
    canManageBilling &&
    isBillingAmountWithinBalance(adjustmentAmount, invoiceBalanceDue) &&
    adjustmentReason.trim().length <= BILLING_ADJUSTMENT_REASON_MAX_LENGTH &&
    !applyAdjustment.isPending;

  const handleOpenForm = () => {
    paymentOperationId.current = null;
    setPaymentAmount(remaining.toFixed(2));
    setShowPaymentForm(true);
  };

  const handleOpenAdjustmentForm = () => {
    adjustmentOperationId.current = null;
    setAdjustmentAmount(remaining.toFixed(2));
    setShowAdjustmentForm(true);
  };

  const handleRecordPayment = () => {
    if (!canRecordPayment) return;
    paymentOperationId.current ??= crypto.randomUUID();
    recordPayment.mutate({
      invoiceId,
      operationId: paymentOperationId.current,
      amount: paymentAmount.trim(),
      method: paymentMethod as any,
      notes: paymentNotes.trim() || undefined,
    });
  };

  const handleApplyAdjustment = () => {
    if (!canApplyAdjustment) return;
    adjustmentOperationId.current ??= crypto.randomUUID();
    applyAdjustment.mutate({
      invoiceId,
      operationId: adjustmentOperationId.current,
      type: adjustmentType,
      amount: adjustmentAmount.trim(),
      reason: adjustmentReason.trim() || undefined,
    });
  };

  const closeRefundDialog = () => {
    if (refundPayment.isPending) return;
    setRefundTarget(null);
    setRefundReason("");
    setRefundDueDate("");
  };

  const confirmRefund = () => {
    if (
      !refundTarget ||
      refundReason.trim().length < BILLING_ACTION_REASON_MIN_LENGTH
    ) {
      return;
    }
    refundPayment.mutate({
      paymentId: refundTarget.paymentId,
      reason: refundReason.trim(),
      dueDate: refundDueDate || undefined,
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h4 className="text-sm font-medium">
          {isAr ? "المدفوعات والتسويات" : <>Payments &amp; Adjustments</>}
        </h4>
        {canCollect && (
          <div className="grid w-full grid-cols-1 gap-2 sm:w-auto sm:grid-cols-3">
            <Button
              variant="outline"
              size="sm"
              className="w-full sm:w-auto"
              onClick={handleOpenForm}
            >
              <DollarSign className="me-1 h-3.5 w-3.5" />
              {isAr ? "تسجيل دفعة" : "Record Payment"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="w-full sm:w-auto"
              disabled={
                cardCheckout.isPending ||
                cardPaymentStatus.isLoading ||
                !cardPaymentsEnabled
              }
              onClick={() => cardCheckout.mutate({ invoiceId })}
              title={
                cardPaymentsUnavailable
                  ? isAr
                    ? "الدفع بالبطاقة غير مُعد"
                    : "Card payments are not configured"
                  : isAr
                    ? "تحصيل بالبطاقة"
                    : "Take card payment"
              }
            >
              {cardCheckout.isPending ? (
                <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />
              ) : (
                <CreditCard className="me-1 h-3.5 w-3.5" />
              )}
              {isAr ? "دفع بالبطاقة" : "Take Card"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="w-full sm:w-auto"
              onClick={handleOpenAdjustmentForm}
            >
              <DollarSign className="me-1 h-3.5 w-3.5" />
              {isAr ? "إشعار دائن / شطب" : "Credit / Write Off"}
            </Button>
          </div>
        )}
      </div>

      {canCollect && cardPaymentsUnavailable && (
        <p className="text-xs text-muted-foreground">
          {isAr ? "الدفع بالبطاقة غير مُعد لهذه العيادة." : "Card payments are not configured."}
        </p>
      )}

      <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
        <span>{isAr ? "المدفوع" : "Paid"} <Bdi>{formatCurrency(invoicePaidAmount)}</Bdi></span>
        <span>{isAr ? "التسويات" : "Adjusted"} <Bdi>{formatCurrency(invoiceAdjustedAmount)}</Bdi></span>
        <span>{isAr ? "الرصيد" : "Balance"} <Bdi>{formatCurrency(invoiceBalanceDue)}</Bdi></span>
      </div>

      {/* Payment form */}
      {showPaymentForm && (
        <div className="rounded-lg border border-border bg-background p-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor={`payment-amount-${invoiceId}`}
                className="block text-xs font-medium text-muted-foreground mb-1"
              >
                {isAr ? "المبلغ" : "Amount"}
              </label>
              <Input
                id={`payment-amount-${invoiceId}`}
                type="number"
                step="0.01"
                min={BILLING_PAYMENT_AMOUNT_MIN}
                max={amountInputMax}
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <label
                htmlFor={`payment-method-${invoiceId}`}
                className="block text-xs font-medium text-muted-foreground mb-1"
              >
                {isAr ? "طريقة الدفع" : "Method"}
              </label>
              <select
                id={`payment-method-${invoiceId}`}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {isAr ? m.labelAr : m.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor={`payment-notes-${invoiceId}`}
                className="block text-xs font-medium text-muted-foreground mb-1"
              >
                {isAr ? "ملاحظات (اختياري)" : "Notes (optional)"}
              </label>
              <Input
                id={`payment-notes-${invoiceId}`}
                value={paymentNotes}
                maxLength={BILLING_NOTES_MAX_LENGTH}
                onChange={(e) => setPaymentNotes(e.target.value)}
                placeholder={isAr ? "المرجع، رقم الشيك، إلخ." : "Reference, check #, etc."}
              />
            </div>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <Button
              size="sm"
              className="w-full sm:w-auto"
              onClick={handleRecordPayment}
              disabled={!canRecordPayment}
            >
              {recordPayment.isPending
                ? isAr ? "جاري التسجيل..." : "Recording..."
                : isAr ? "تسجيل الدفعة" : "Record Payment"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="w-full sm:w-auto"
              disabled={recordPayment.isPending}
              onClick={() => {
                paymentOperationId.current = null;
                setShowPaymentForm(false);
              }}
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
          </div>
          {recordPayment.isError && (
            <p className="text-xs text-destructive">
              {recordPayment.error.message}
            </p>
          )}
        </div>
      )}

      {showAdjustmentForm && (
        <div className="space-y-3 rounded-lg border border-border bg-background p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor={`adjustment-type-${invoiceId}`}
                className="block text-xs font-medium text-muted-foreground mb-1"
              >
                {isAr ? "النوع" : "Type"}
              </label>
              <select
                id={`adjustment-type-${invoiceId}`}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={adjustmentType}
                onChange={(e) =>
                  setAdjustmentType(e.target.value as "credit" | "write_off")
                }
              >
                <option value="credit">{adjustmentTypeLabel("credit", isAr)}</option>
                <option value="write_off">{adjustmentTypeLabel("write_off", isAr)}</option>
              </select>
            </div>
            <div>
              <label
                htmlFor={`adjustment-amount-${invoiceId}`}
                className="block text-xs font-medium text-muted-foreground mb-1"
              >
                {isAr ? "المبلغ" : "Amount"}
              </label>
              <Input
                id={`adjustment-amount-${invoiceId}`}
                type="number"
                step="0.01"
                min={BILLING_PAYMENT_AMOUNT_MIN}
                max={amountInputMax}
                value={adjustmentAmount}
                onChange={(e) => setAdjustmentAmount(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <label
                htmlFor={`adjustment-reason-${invoiceId}`}
                className="block text-xs font-medium text-muted-foreground mb-1"
              >
                {isAr ? "السبب" : "Reason"}
              </label>
              <Input
                id={`adjustment-reason-${invoiceId}`}
                value={adjustmentReason}
                maxLength={BILLING_ADJUSTMENT_REASON_MAX_LENGTH}
                onChange={(e) => setAdjustmentReason(e.target.value)}
                placeholder={isAr ? "خصم، مجاملة، دين معدوم" : "Discount, courtesy, bad debt"}
              />
            </div>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <Button
              size="sm"
              className="w-full sm:w-auto"
              onClick={handleApplyAdjustment}
              disabled={!canApplyAdjustment}
            >
              {applyAdjustment.isPending
                ? isAr ? "جاري التطبيق..." : "Applying..."
                : isAr ? "تطبيق التسوية" : "Apply Adjustment"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="w-full sm:w-auto"
              disabled={applyAdjustment.isPending}
              onClick={() => {
                adjustmentOperationId.current = null;
                setShowAdjustmentForm(false);
              }}
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
          </div>
          {applyAdjustment.isError && (
            <p className="text-xs text-destructive">
              {applyAdjustment.error.message}
            </p>
          )}
        </div>
      )}

      {/* Payment list */}
      {paymentsQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <span>
            {isAr
              ? "تعذّر تحميل المدفوعات، قد لا تظهر كل الدفعات المسجلة."
              : "Couldn't load payments, so recorded payments may be missing here."}
          </span>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void paymentsQuery.refetch()}>
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : paymentsQuery.isLoading ? (
        <p className="text-xs text-muted-foreground">
          {isAr ? "جاري تحميل المدفوعات..." : "Loading payments..."}
        </p>
      ) : paymentsQuery.data && paymentsQuery.data.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className="py-2 text-start font-medium text-muted-foreground">
                {isAr ? "التاريخ" : "Date"}
              </th>
              <th className="py-2 text-end font-medium text-muted-foreground">
                {isAr ? "المبلغ" : "Amount"}
              </th>
              <th className="py-2 text-start font-medium text-muted-foreground">
                {isAr ? "الطريقة" : "Method"}
              </th>
              <th className="py-2 text-start font-medium text-muted-foreground">
                {isAr ? "استلمها" : "Received By"}
              </th>
              <th className="py-2 text-start font-medium text-muted-foreground">
                {isAr ? "ملاحظات" : "Notes"}
              </th>
              {canRefund && <th className="py-2" />}
            </tr>
          </thead>
          <tbody>
            {paymentsQuery.data.map((payment) => (
              <tr
                key={payment.id}
                className="border-b border-border/50 last:border-0"
              >
                <td className="py-2 text-muted-foreground">
                  {payment.receivedAt
                    ? formatBillingInstantDate(
                        payment.receivedAt,
                        billingTimeZone,
                        locale
                      )
                    : "\u2014"}
                </td>
                <td
                  className={`py-2 text-end tabular-nums font-medium ${
                    Number(payment.amount) < 0
                      ? "text-destructive"
                      : "text-green-600"
                  }`}
                >
                  <Bdi>{formatCurrency(payment.amount)}</Bdi>
                </td>
                <td className="py-2 capitalize text-muted-foreground">
                  {paymentMethodLabel(payment.method, isAr)}
                </td>
                <td className="py-2 text-muted-foreground">
                  {payment.receivedByName ?? "\u2014"}
                </td>
                <td className="py-2 text-muted-foreground">
                  {payment.notes || "\u2014"}
                </td>
                {canRefund && (
                  <td className="py-2 text-end">
                    {Number(payment.amount) > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                        disabled={refundPayment.isPending}
                        onClick={() => {
                          setRefundReason("");
                          setRefundDueDate(invoiceDueDate ?? "");
                          setRefundTarget({
                            paymentId: payment.id,
                            amount: payment.amount,
                          });
                        }}
                      >
                        {isAr ? "استرداد" : "Refund"}
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {isAr ? "لا توجد مدفوعات مسجلة." : "No payments recorded."}
        </p>
      )}

      {adjustmentsQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <span>
            {isAr ? "تعذّر تحميل التسويات." : "Couldn't load credits and write-offs."}
          </span>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void adjustmentsQuery.refetch()}>
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : adjustmentsQuery.isLoading ? (
        <p className="text-xs text-muted-foreground">
          {isAr ? "جاري تحميل التسويات..." : "Loading adjustments..."}
        </p>
      ) : adjustmentsQuery.data && adjustmentsQuery.data.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className="py-2 text-start font-medium text-muted-foreground">
                {isAr ? "التاريخ" : "Date"}
              </th>
              <th className="py-2 text-start font-medium text-muted-foreground">
                {isAr ? "النوع" : "Type"}
              </th>
              <th className="py-2 text-end font-medium text-muted-foreground">
                {isAr ? "المبلغ" : "Amount"}
              </th>
              <th className="py-2 text-start font-medium text-muted-foreground">
                {isAr ? "بواسطة" : "Created By"}
              </th>
              <th className="py-2 text-start font-medium text-muted-foreground">
                {isAr ? "السبب" : "Reason"}
              </th>
            </tr>
          </thead>
          <tbody>
            {adjustmentsQuery.data.map((adjustment) => (
              <tr
                key={adjustment.id}
                className="border-b border-border/50 last:border-0"
              >
                <td className="py-2 text-muted-foreground">
                  {adjustment.createdAt
                    ? formatBillingInstantDate(
                        adjustment.createdAt,
                        billingTimeZone,
                        locale
                      )
                    : "\u2014"}
                </td>
                <td className="py-2 capitalize text-muted-foreground">
                  {adjustmentTypeLabel(adjustment.type, isAr)}
                </td>
                <td className="py-2 text-end tabular-nums font-medium text-teal-600">
                  <Bdi>{formatCurrency(adjustment.amount)}</Bdi>
                </td>
                <td className="py-2 text-muted-foreground">
                  {adjustment.createdByName ?? "\u2014"}
                </td>
                <td className="py-2 text-muted-foreground">
                  {adjustment.reason || "\u2014"}
                </td>
              </tr>
            ))}
          </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {isAr ? "لا توجد إشعارات دائنة أو ديون مشطوبة." : "No credits or write-offs recorded."}
        </p>
      )}
      <ActionConfirmationDialog
        open={refundTarget !== null}
        title={isAr ? "استرداد الدفعة؟" : "Refund payment?"}
        description={
          isAr
            ? `استرداد ${formatCurrency(refundTarget?.amount ?? "0")}؟ تُسترد دفعات البطاقة عبر Stripe.`
            : `Refund ${formatCurrency(refundTarget?.amount ?? "0")}? Card payments are refunded through Stripe.`
        }
        confirmLabel={isAr ? "استرداد الدفعة" : "Refund payment"}
        confirmVariant="destructive"
        isPending={refundPayment.isPending}
        reason={{
          label: isAr ? "سبب الاسترداد" : "Reason for refund",
          value: refundReason,
          onChange: setRefundReason,
          placeholder: isAr
            ? "اشرح سبب الاسترداد لسجل التدقيق"
            : "Explain the refund for the audit trail",
          minLength: BILLING_ACTION_REASON_MIN_LENGTH,
          maxLength: BILLING_ACTION_REASON_MAX_LENGTH,
        }}
        onCancel={closeRefundDialog}
        onConfirm={confirmRefund}
      >
        <label
          htmlFor={`refund-due-date-${invoiceId}`}
          className="text-sm font-medium"
        >
          {isAr
            ? "تاريخ الاستحقاق إذا أعاد هذا الاسترداد فتح رصيد الزيارة"
            : "Due date if this refund reopens the visit balance"}
        </label>
        <Input
          id={`refund-due-date-${invoiceId}`}
          type="date"
          className="mt-2"
          value={refundDueDate}
          disabled={refundPayment.isPending || Boolean(invoiceDueDate)}
          onChange={(event) => setRefundDueDate(event.target.value)}
        />
        <p className="mt-1 text-xs text-muted-foreground">
          {isAr
            ? "مطلوب عندما تتحول زيارة مكتملة ومدفوعة إلى ذمم مدينة."
            : "Required when a completed, paid visit becomes accounts receivable."}
        </p>
      </ActionConfirmationDialog>
    </div>
  );
}

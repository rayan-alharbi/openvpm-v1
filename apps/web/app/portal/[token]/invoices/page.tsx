"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertCircle, CreditCard, Receipt } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { EmptyState } from "@/components/common/empty-state";
import { formatPortalDate, portalIntlLocale } from "@/lib/portal/date";
import {
  isSafePortalCheckoutRedirectUrl,
  portalPaymentBanner,
} from "@/lib/portal/payments";
import { fetchWithClientTimeout } from "@/lib/client-fetch";
import { useTranslation } from "@/lib/i18n";

const statusStyles: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-info-subtle text-info-subtle-foreground",
  paid: "bg-success-subtle text-success-subtle-foreground",
  overdue: "bg-destructive-subtle text-destructive-subtle-foreground",
  void: "bg-muted text-muted-foreground/70",
  estimate: "bg-primary/10 text-primary",
};

const statusLabels: Record<string, { en: string; ar: string }> = {
  draft: { en: "Draft", ar: "مسودة" },
  sent: { en: "Sent", ar: "مُرسلة" },
  paid: { en: "Paid", ar: "مدفوعة" },
  overdue: { en: "Overdue", ar: "متأخرة" },
  void: { en: "Void", ar: "ملغاة" },
  estimate: { en: "Estimate", ar: "تقدير" },
};

function statusLabel(status: string, isAr: boolean): string {
  const label = statusLabels[status];
  if (!label) return status;
  return isAr ? label.ar : label.en;
}

function formatDate(
  d: string | Date | null,
  country: string | null | undefined,
  timeZone: string | null | undefined,
  locale: string,
): string {
  return formatPortalDate(d, country, timeZone, locale);
}

/**
 * Money in the UI language with Latin digits. The country locale alone
 * ("ar-SA") printed Arabic-Indic digits even on the English portal.
 */
function formatCurrency(
  amount: string | number | null,
  currency: string = "usd",
  country: string | null | undefined,
  locale: string,
): string {
  const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
  return new Intl.NumberFormat(portalIntlLocale(country, locale), {
    style: "currency",
    currency: currency.toUpperCase(),
    useGrouping: true,
    ...(currency.toLowerCase() === "jpy" ? { maximumFractionDigits: 2 } : {}),
  }).format(Number.isFinite(n) ? (n as number) : 0);
}

function PayButton({ invoiceId, isAr }: { invoiceId: string; isAr: boolean }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fallbackError = isAr
    ? "تعذّر بدء الدفع. حاول مرة أخرى أو تواصل مع العيادة."
    : "Unable to start payment";

  const handlePay = async () => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWithClientTimeout("/api/portal/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoiceId }),
      });
      // A proxy or gateway error can return HTML; never surface a JSON
      // parse error ("Unexpected token <") to the pet owner.
      const data = (await res.json().catch(() => ({}))) as {
        url?: unknown;
        error?: string;
      };
      if (!res.ok || !isSafePortalCheckoutRedirectUrl(data.url)) {
        throw new Error(isAr ? fallbackError : data.error ?? fallbackError);
      }
      window.location.href = data.url;
    } catch (err) {
      setError(
        !isAr && err instanceof Error && err.message ? err.message : fallbackError,
      );
      setLoading(false);
    }
  };

  return (
    <div className="flex w-full flex-col items-start gap-1 sm:w-auto">
      <button
        type="button"
        onClick={handlePay}
        disabled={loading}
        className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 sm:w-auto"
      >
        <CreditCard className="h-4 w-4" aria-hidden="true" />
        {loading
          ? isAr
            ? "جارٍ فتح صفحة الدفع الآمنة..."
            : "Opening secure checkout..."
          : isAr
            ? "ادفع بأمان عبر الإنترنت"
            : "Pay securely online"}
      </button>
      <span className="text-xs text-muted-foreground">
        {isAr ? "بواسطة Stripe" : "Powered by Stripe"}
      </span>
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}

function PaymentUnavailable({ isAr }: { isAr: boolean }) {
  return (
    <p className="text-sm text-muted-foreground">
      {isAr
        ? "الدفع الإلكتروني غير متاح مؤقتًا. تواصل مع العيادة لإتمام الدفع."
        : "Online payment is temporarily unavailable. Please contact the clinic to pay."}
    </p>
  );
}

export default function InvoicesPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const searchParams = useSearchParams();
  const returnedInvoiceId = searchParams.get("invoice");
  const paymentBanner = portalPaymentBanner(
    searchParams.get("payment"),
    returnedInvoiceId,
  );

  const { data, isLoading, error, refetch } = trpc.portal.getInvoices.useQuery({});

  if (isLoading) {
    return (
      <div className="space-y-4 animate-pulse" role="status" aria-label={isAr ? "جارٍ تحميل الفواتير" : "Loading invoices"}>
        <div className="h-10 w-40 rounded-lg bg-muted" />
        <div className="h-28 rounded-xl border border-border bg-card" />
        <div className="h-28 rounded-xl border border-border bg-card" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-xl">
        <EmptyState
          className="py-12"
          icon={AlertCircle}
          title={isAr ? "تعذّر تحميل الفواتير" : "Unable to load invoices"}
          description={
            isAr
              ? "حدّث الصفحة أو تواصل مع عيادتك إذا انتهت صلاحية رابط البوابة."
              : "Please refresh this page or contact your clinic if the portal link has expired."
          }
          action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => void refetch() }}
        />
      </div>
    );
  }

  return (
    <div>
      <Link
        href="/portal"
        className="mb-6 inline-flex items-center gap-1 text-sm text-primary hover:text-primary/80"
      >
        <svg
          className="h-4 w-4 rtl:rotate-180"
          aria-hidden="true"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M15.75 19.5L8.25 12l7.5-7.5"
          />
        </svg>
        {isAr ? "العودة إلى البوابة" : "Back to portal"}
      </Link>

      <h1 className="text-2xl font-bold text-foreground mb-8">
        {isAr ? "الفواتير" : "Invoices"}
      </h1>

      {paymentBanner && (
        <div
          role="status"
          className={`mb-6 rounded-lg border p-4 text-sm ${
            paymentBanner.kind === "success"
              ? "border-success/30 bg-success-subtle text-success-subtle-foreground"
              : "border-info/30 bg-info-subtle text-info-subtle-foreground"
          }`}
        >
          {isAr
            ? paymentBanner.kind === "success"
              ? returnedInvoiceId
                ? "تم استلام الدفع للفاتورة المحددة. سيُحدَّث الرصيد عند اكتمال المعالجة."
                : "تم استلام الدفع. ستُحدَّث قائمة الفواتير عند اكتمال معالجة الدفع."
              : "تم إلغاء الدفع. لم يتم خصم أي مبلغ."
            : paymentBanner.message}
        </div>
      )}

      {data.length === 0 ? (
        <EmptyState
          className="py-12"
          icon={Receipt}
          title={isAr ? "لا توجد فواتير بعد" : "No invoices yet"}
          description={
            isAr
              ? "ستظهر هنا الفواتير والتقديرات من عيادتك."
              : "Invoices and estimates from your clinic will appear here."
          }
        />
      ) : (
        <>
          {/* Mobile cards */}
          <div className="sm:hidden space-y-3">
            {data.map((inv) => {
              const balance = Number(inv.balanceDue ?? 0);
              const adjusted = Number(inv.adjustedAmount ?? 0);
              const status = inv.isEstimate ? "estimate" : inv.status;
              const isReturnedInvoice = returnedInvoiceId === inv.id;
              const isPayable =
                balance > 0 &&
                !inv.isEstimate &&
                (inv.status === "sent" || inv.status === "overdue");
              const canPay = isPayable && inv.onlinePaymentsEnabled;
              return (
                <div
                  key={inv.id}
                  className={`rounded-xl border bg-card p-4 ${
                    isReturnedInvoice
                      ? "border-primary/40 bg-primary/5 ring-1 ring-primary/20"
                      : "border-border"
                  }`}
                >
                  <div className="flex items-start justify-between mb-2">
                    <div>
                      <p className="font-medium text-foreground tabular-data">
                        {formatCurrency(inv.total, inv.currency, inv.country, locale)}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {formatDate(inv.createdAt, inv.country, inv.timezone, locale)}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
                        statusStyles[status] || "bg-muted text-muted-foreground"
                      }`}
                    >
                      {statusLabel(status, isAr)}
                    </span>
                  </div>
                  {inv.patientName && (
                    <p className="text-sm text-muted-foreground">
                      {isAr ? "الحيوان:" : "Patient:"} {inv.patientName}
                    </p>
                  )}
                  <div className="flex justify-between mt-2 text-sm tabular-data">
                    <span className="text-muted-foreground">
                      {isAr ? "المدفوع:" : "Paid:"}{" "}
                      {formatCurrency(
                        inv.paidAmount,
                        inv.currency,
                        inv.country,
                        locale,
                      )}
                    </span>
                    {adjusted > 0 && (
                      <span className="text-muted-foreground">
                        {isAr ? "المعدَّل:" : "Adjusted:"}{" "}
                        {formatCurrency(
                          inv.adjustedAmount,
                          inv.currency,
                          inv.country,
                          locale,
                        )}
                      </span>
                    )}
                    {balance > 0 && (
                      <span className="font-medium text-destructive">
                        {isAr ? "الرصيد:" : "Balance:"}{" "}
                        {formatCurrency(balance, inv.currency, inv.country, locale)}
                      </span>
                    )}
                  </div>
                  {inv.dueDate && (
                    <p className="text-xs text-muted-foreground mt-1">
                      {isAr ? "الاستحقاق:" : "Due:"}{" "}
                      {formatDate(inv.dueDate, inv.country, inv.timezone, locale)}
                    </p>
                  )}
                  {canPay && (
                    <div className="mt-3">
                      <PayButton invoiceId={inv.id} isAr={isAr} />
                    </div>
                  )}
                  {isPayable && !inv.onlinePaymentsEnabled && (
                    <div className="mt-3">
                      <PaymentUnavailable isAr={isAr} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop table */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-start text-muted-foreground">
                  <th scope="col" className="pb-2 pe-4 text-start font-medium">
                    {isAr ? "التاريخ" : "Date"}
                  </th>
                  <th scope="col" className="pb-2 pe-4 text-start font-medium">
                    {isAr ? "الحيوان" : "Patient"}
                  </th>
                  <th scope="col" className="pb-2 pe-4 font-medium text-end">
                    {isAr ? "الإجمالي" : "Total"}
                  </th>
                  <th scope="col" className="pb-2 pe-4 font-medium text-end">
                    {isAr ? "المدفوع" : "Paid"}
                  </th>
                  <th scope="col" className="pb-2 font-medium text-end">
                    {isAr ? "الرصيد" : "Balance"}
                  </th>
                  <th scope="col" className="pb-2 ps-6 pe-4 text-start font-medium">
                    {isAr ? "الحالة" : "Status"}
                  </th>
                  <th scope="col" className="pb-2 pe-4 text-start font-medium">
                    {isAr ? "تاريخ الاستحقاق" : "Due Date"}
                  </th>
                  <th scope="col" className="pb-2 font-medium">
                    <span className="sr-only">{isAr ? "الدفع" : "Payment"}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.map((inv) => {
                  const balance = Number(inv.balanceDue ?? 0);
                  const adjusted = Number(inv.adjustedAmount ?? 0);
                  const status = inv.isEstimate ? "estimate" : inv.status;
                  const isReturnedInvoice = returnedInvoiceId === inv.id;
                  const isPayable =
                    balance > 0 &&
                    !inv.isEstimate &&
                    (inv.status === "sent" || inv.status === "overdue");
                  const canPay = isPayable && inv.onlinePaymentsEnabled;
                  return (
                    <tr
                      key={inv.id}
                      className={
                        isReturnedInvoice ? "bg-primary/5" : undefined
                      }
                    >
                      <td className="py-3 pe-4 text-muted-foreground tabular-data">
                        {formatDate(inv.createdAt, inv.country, inv.timezone, locale)}
                      </td>
                      <td className="py-3 pe-4 text-foreground">
                        {inv.patientName || "—"}
                      </td>
                      <td className="py-3 pe-4 text-end font-medium text-foreground tabular-data">
                        {formatCurrency(inv.total, inv.currency, inv.country, locale)}
                      </td>
                      <td className="py-3 pe-4 text-end text-muted-foreground tabular-data">
                        {formatCurrency(
                          inv.paidAmount,
                          inv.currency,
                          inv.country,
                          locale,
                        )}
                        {adjusted > 0 && (
                          <span className="block text-xs text-muted-foreground/80">
                            {isAr ? "معدَّل" : "Adj"}{" "}
                            {formatCurrency(
                              inv.adjustedAmount,
                              inv.currency,
                              inv.country,
                              locale,
                            )}
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-3 text-end font-medium tabular-data ${balance > 0 ? "text-destructive" : "text-success"}`}
                      >
                        {formatCurrency(balance, inv.currency, inv.country, locale)}
                      </td>
                      <td className="py-3 ps-6 pe-4">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
                            statusStyles[status] || "bg-muted text-muted-foreground"
                          }`}
                        >
                          {statusLabel(status, isAr)}
                        </span>
                      </td>
                      <td className="py-3 pe-4 text-muted-foreground tabular-data">
                        {formatDate(inv.dueDate, inv.country, inv.timezone, locale)}
                      </td>
                      <td className="py-3">
                        {canPay && (
                          <PayButton invoiceId={inv.id} isAr={isAr} />
                        )}
                        {isPayable && !inv.onlinePaymentsEnabled && (
                          <PaymentUnavailable isAr={isAr} />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

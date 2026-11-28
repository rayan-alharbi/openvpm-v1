"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertCircle, CreditCard, Receipt } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { EmptyState } from "@/components/common/empty-state";
import { formatCurrency as formatCurrencyBase } from "@/lib/locale/format";
import { formatPortalDate } from "@/lib/portal/date";
import {
  isSafePortalCheckoutRedirectUrl,
  portalPaymentBanner,
} from "@/lib/portal/payments";
import { fetchWithClientTimeout } from "@/lib/client-fetch";

const statusStyles: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-info-subtle text-info-subtle-foreground",
  paid: "bg-success-subtle text-success-subtle-foreground",
  overdue: "bg-destructive-subtle text-destructive-subtle-foreground",
  void: "bg-muted text-muted-foreground/70",
  estimate: "bg-primary/10 text-primary",
};

function formatDate(
  d: string | Date | null,
  country?: string | null,
  timeZone?: string | null,
): string {
  return formatPortalDate(d, country, timeZone);
}

function formatCurrency(
  amount: string | number | null,
  currency: string = "usd",
  country?: string | null,
): string {
  return formatCurrencyBase(amount, currency, country);
}

function PayButton({ invoiceId }: { invoiceId: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePay = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWithClientTimeout("/api/portal/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoiceId }),
      });
      const data = await res.json();
      if (!res.ok || !isSafePortalCheckoutRedirectUrl(data.url)) {
        throw new Error(data.error ?? "Unable to start payment");
      }
      window.location.href = data.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start payment");
      setLoading(false);
    }
  };

  return (
    <div className="flex w-full flex-col items-start gap-1 sm:w-auto">
      <button
        onClick={handlePay}
        disabled={loading}
        className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 sm:w-auto"
      >
        <CreditCard className="h-4 w-4" aria-hidden="true" />
        {loading ? "Opening secure checkout..." : "Pay securely online"}
      </button>
      <span className="text-xs text-muted-foreground">Powered by Stripe</span>
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}

function PaymentUnavailable() {
  return (
    <p className="text-sm text-muted-foreground">
      Online payment is temporarily unavailable. Please contact the clinic to
      pay.
    </p>
  );
}

export default function InvoicesPage() {
  const searchParams = useSearchParams();
  const returnedInvoiceId = searchParams.get("invoice");
  const paymentBanner = portalPaymentBanner(
    searchParams.get("payment"),
    returnedInvoiceId,
  );

  const { data, isLoading, error, refetch } = trpc.portal.getInvoices.useQuery({});

  if (isLoading) {
    return (
      <div className="space-y-4 animate-pulse" aria-label="Loading invoices">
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
          title="Unable to load invoices"
          description="Please refresh this page or contact your clinic if the portal link has expired."
          action={{ label: "Retry", onClick: () => void refetch() }}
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
          className="h-4 w-4"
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
        Back to portal
      </Link>

      <h1 className="text-2xl font-bold text-foreground mb-8">Invoices</h1>

      {paymentBanner && (
        <div
          className={`mb-6 rounded-lg border p-4 text-sm ${
            paymentBanner.kind === "success"
              ? "border-success/30 bg-success-subtle text-success-subtle-foreground"
              : "border-info/30 bg-info-subtle text-info-subtle-foreground"
          }`}
        >
          {paymentBanner.message}
        </div>
      )}

      {data.length === 0 ? (
        <EmptyState
          className="py-12"
          icon={Receipt}
          title="No invoices yet"
          description="Invoices and estimates from your clinic will appear here."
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
                        {formatCurrency(inv.total, inv.currency, inv.country)}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {formatDate(inv.createdAt, inv.country, inv.timezone)}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
                        statusStyles[status] || "bg-muted text-muted-foreground"
                      }`}
                    >
                      {status}
                    </span>
                  </div>
                  {inv.patientName && (
                    <p className="text-sm text-muted-foreground">
                      Patient: {inv.patientName}
                    </p>
                  )}
                  <div className="flex justify-between mt-2 text-sm tabular-data">
                    <span className="text-muted-foreground">
                      Paid:{" "}
                      {formatCurrency(
                        inv.paidAmount,
                        inv.currency,
                        inv.country,
                      )}
                    </span>
                    {adjusted > 0 && (
                      <span className="text-muted-foreground">
                        Adjusted:{" "}
                        {formatCurrency(
                          inv.adjustedAmount,
                          inv.currency,
                          inv.country,
                        )}
                      </span>
                    )}
                    {balance > 0 && (
                      <span className="font-medium text-destructive">
                        Balance:{" "}
                        {formatCurrency(balance, inv.currency, inv.country)}
                      </span>
                    )}
                  </div>
                  {inv.dueDate && (
                    <p className="text-xs text-muted-foreground mt-1">
                      Due: {formatDate(inv.dueDate, inv.country, inv.timezone)}
                    </p>
                  )}
                  {canPay && (
                    <div className="mt-3">
                      <PayButton invoiceId={inv.id} />
                    </div>
                  )}
                  {isPayable && !inv.onlinePaymentsEnabled && (
                    <div className="mt-3">
                      <PaymentUnavailable />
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
                  <th className="pb-2 pe-4 font-medium">Date</th>
                  <th className="pb-2 pe-4 font-medium">Patient</th>
                  <th className="pb-2 pe-4 font-medium text-end">Total</th>
                  <th className="pb-2 pe-4 font-medium text-end">Paid</th>
                  <th className="pb-2 font-medium text-end">Balance</th>
                  <th className="pb-2 ps-6 pe-4 font-medium">Status</th>
                  <th className="pb-2 pe-4 font-medium">Due Date</th>
                  <th className="pb-2 font-medium" />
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
                        {formatDate(inv.createdAt, inv.country, inv.timezone)}
                      </td>
                      <td className="py-3 pe-4 text-foreground">
                        {inv.patientName || "-"}
                      </td>
                      <td className="py-3 pe-4 text-end font-medium text-foreground tabular-data">
                        {formatCurrency(inv.total, inv.currency, inv.country)}
                      </td>
                      <td className="py-3 pe-4 text-end text-muted-foreground tabular-data">
                        {formatCurrency(
                          inv.paidAmount,
                          inv.currency,
                          inv.country,
                        )}
                        {adjusted > 0 && (
                          <span className="block text-xs text-muted-foreground/80">
                            Adj{" "}
                            {formatCurrency(
                              inv.adjustedAmount,
                              inv.currency,
                              inv.country,
                            )}
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-3 text-end font-medium tabular-data ${balance > 0 ? "text-destructive" : "text-success"}`}
                      >
                        {formatCurrency(balance, inv.currency, inv.country)}
                      </td>
                      <td className="py-3 ps-6 pe-4">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
                            statusStyles[status] || "bg-muted text-muted-foreground"
                          }`}
                        >
                          {status}
                        </span>
                      </td>
                      <td className="py-3 pe-4 text-muted-foreground tabular-data">
                        {formatDate(inv.dueDate, inv.country, inv.timezone)}
                      </td>
                      <td className="py-3">
                        {canPay && (
                          <PayButton invoiceId={inv.id} />
                        )}
                        {isPayable && !inv.onlinePaymentsEnabled && (
                          <PaymentUnavailable />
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

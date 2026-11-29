"use client";

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { formatNumber, intlLocale, useTranslation } from "@/lib/i18n";

type OfferedLine = {
  id: string;
  description: string;
  offeredQuantity: string;
  unitPrice: string;
  lineTotal: string;
};

type PendingPlan = {
  status: "pending";
  title: string;
  patientName: string;
  revisionNumber: number;
  currency: string;
  subtotal: string;
  tax: string;
  total: string;
  lines: OfferedLine[];
};

type Decision = {
  decision: "accepted" | "declined" | null;
  acceptedQuantity: string;
  declineReason: string;
};

type ViewState =
  | { kind: "loading" }
  | { kind: "expired" }
  | { kind: "error"; message: string }
  | { kind: "complete" }
  | { kind: "ready"; plan: PendingPlan };

function money(value: string | number, currency: string, locale: string): string {
  const amount = Number(value);
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  // The browser default locale ignored the chosen language; an Arabic owner
  // on an English-language phone saw "SAR 1,150.00" and vice versa.
  try {
    return new Intl.NumberFormat(intlLocale(locale), {
      style: "currency",
      currency,
    }).format(safeAmount);
  } catch {
    // An unexpected currency code must not take down the whole plan page.
    return `${formatNumber(safeAmount, locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency.toUpperCase()}`;
  }
}

/** "1.000" -> "1", "2.500" -> "2.5" in the UI locale. */
function quantity(value: string, locale: string): string {
  const n = Number(value);
  return Number.isFinite(n)
    ? formatNumber(n, locale, { maximumFractionDigits: 3 })
    : value;
}

/**
 * Arabic keyboards type Arabic-Indic digits and "٫" as the decimal mark;
 * normalise them so "١٫٥" is accepted as 1.5 instead of rejected.
 */
function normalizeQuantityInput(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫,]/g, ".");
}

/** A positive decimal no larger than what the clinic offered. */
function isAcceptedQuantityValid(value: string, offered: string): boolean {
  const trimmed = normalizeQuantityInput(value).trim();
  if (!/^\d+(\.\d{1,3})?$/.test(trimmed)) return false;
  const quantity = Number(trimmed);
  return quantity > 0 && quantity <= Number(offered);
}

export function TreatmentPlanDecisionClient({ token }: { token: string }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [state, setState] = useState<ViewState>({ kind: "loading" });
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    fetch(`/api/treatment-plan/${encodeURIComponent(token)}`)
      .then(async (response) => {
        if (cancelled) return;
        if (response.status === 404) {
          setState({ kind: "expired" });
          return;
        }
        if (!response.ok) {
          setState({ kind: "error", message: "load" });
          return;
        }
        const data = (await response.json()) as
          | PendingPlan
          | {
              status: "awaiting_signature" | "completed";
              signUrl: string | null;
            };
        if (data.status === "awaiting_signature" && data.signUrl) {
          window.location.assign(data.signUrl);
          return;
        }
        if (data.status === "completed") {
          setState({ kind: "complete" });
          return;
        }
        if (data.status !== "pending") {
          setState({ kind: "expired" });
          return;
        }
        setDecisions(
          Object.fromEntries(
            data.lines.map((line) => [
              line.id,
              {
                decision: null,
                acceptedQuantity: line.offeredQuantity,
                declineReason: "",
              },
            ]),
          ),
        );
        setState({ kind: "ready", plan: data });
      })
      .catch(() => {
        if (!cancelled) {
          setState({ kind: "error", message: "load" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, reloadNonce]);

  if (state.kind === "loading") {
    return (
      <div
        className="space-y-4 py-10 animate-pulse"
        role="status"
        aria-label={isAr ? "جارٍ تحميل خطة العلاج" : "Loading treatment plan"}
      >
        <div className="h-20 rounded-xl border border-border bg-card" />
        <div className="h-44 rounded-xl border border-border bg-card" />
      </div>
    );
  }

  if (state.kind === "expired" || state.kind === "error") {
    return (
      <div className="flex flex-col items-center gap-3 py-20 text-center">
        <AlertCircle className="h-8 w-8 text-amber-500" aria-hidden="true" />
        <p className="text-sm text-gray-600" role="alert">
          {state.kind === "expired"
            ? isAr
              ? "هذا الرابط لم يعد متاحًا. اطلب رابطًا جديدًا من العيادة."
              : "This link is no longer available. Ask the clinic for a new link."
            : isAr
              ? "تعذّر تحميل الخطة."
              : "The plan could not be loaded."}
        </p>
        {state.kind === "error" ? (
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="mt-1 rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            {isAr ? "إعادة المحاولة" : "Try again"}
          </button>
        ) : null}
      </div>
    );
  }

  if (state.kind === "complete") {
    return (
      <div className="flex flex-col items-center gap-3 py-20 text-center">
        <CheckCircle2 className="h-10 w-10 text-teal-600" aria-hidden="true" />
        <h1 className="text-lg font-semibold text-gray-900">
          {isAr ? "تم توقيع الخطة" : "Plan signed"}
        </h1>
        <p className="text-sm text-gray-600">
          {isAr
            ? "وصلت قراراتك والمستند الموقّع إلى العيادة."
            : "The clinic has your decisions and signed document."}
        </p>
      </div>
    );
  }

  const { plan } = state;
  // `undefined !== null` is true, so a line with no decision entry used to
  // count as decided. Require an explicit accept or decline for every line.
  const allDecided = plan.lines.every((line) =>
    Boolean(decisions[line.id]?.decision),
  );
  const quantitiesValid = plan.lines.every((line) => {
    const choice = decisions[line.id];
    return (
      choice?.decision !== "accepted" ||
      isAcceptedQuantityValid(choice.acceptedQuantity, line.offeredQuantity)
    );
  });
  const canContinue = allDecided && quantitiesValid;
  // Pre-tax value of what the owner is accepting so far, so a partial
  // acceptance does not leave them reading only the full offered total.
  const acceptedSubtotal = plan.lines.reduce((sum, line) => {
    const choice = decisions[line.id];
    if (choice?.decision !== "accepted") return sum;
    if (!isAcceptedQuantityValid(choice.acceptedQuantity, line.offeredQuantity)) {
      return sum;
    }
    const qty = Number(normalizeQuantityInput(choice.acceptedQuantity).trim());
    const unit = Number(line.unitPrice);
    return Number.isFinite(unit) ? sum + qty * unit : sum;
  }, 0);
  const anyAccepted = plan.lines.some(
    (line) => decisions[line.id]?.decision === "accepted",
  );

  async function continueToSignature() {
    if (!canContinue || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const response = await fetch(`/api/treatment-plan/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: plan.lines.map((line) => {
            const choice = decisions[line.id]!;
            return {
              revisionLineId: line.id,
              decision: choice.decision,
              acceptedQuantity:
                choice.decision === "accepted"
                  ? normalizeQuantityInput(choice.acceptedQuantity).trim()
                  : "0.000",
              declineReason:
                choice.decision === "declined"
                  ? choice.declineReason || null
                  : null,
            };
          }),
        }),
      });
      if (response.status === 404) {
        setState({ kind: "expired" });
        return;
      }
      const data = (await response.json().catch(() => null)) as {
        error?: string;
        status?: string;
        signUrl?: string;
      } | null;
      if (!response.ok || !data?.signUrl) {
        setSubmitError(
          isAr
            ? "تعذّر حفظ القرارات. حاول مرة أخرى."
            : data?.error ?? "Decisions could not be saved.",
        );
        return;
      }
      window.location.assign(data.signUrl);
    } catch {
      setSubmitError(
        isAr
          ? "تعذّر حفظ القرارات. تحقق من اتصالك."
          : "Decisions could not be saved. Check your connection.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-gray-950">{plan.title}</h1>
        <p className="mt-1 text-sm text-gray-600">
          {isAr
            ? `لـ ${plan.patientName} · المراجعة ${plan.revisionNumber}`
            : `For ${plan.patientName} · Revision ${plan.revisionNumber}`}
        </p>
      </div>

      <div className="space-y-3">
        {plan.lines.map((line) => {
          const choice = decisions[line.id];
          const quantityErrorId = `quantity-error-${line.id}`;
          const quantityInvalid =
            choice?.decision === "accepted" &&
            !isAcceptedQuantityValid(choice.acceptedQuantity, line.offeredQuantity);
          return (
            <fieldset
              key={line.id}
              className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
            >
              <legend className="sr-only">
                {isAr ? `القرار بشأن ${line.description}` : `Decision for ${line.description}`}
              </legend>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-medium text-gray-950">
                    {line.description}
                  </p>
                  <p className="mt-1 text-sm text-gray-500">
                    {quantity(line.offeredQuantity, locale)} ×{" "}
                    {money(line.unitPrice, plan.currency, locale)}
                  </p>
                </div>
                <p className="font-semibold tabular-nums text-gray-950">
                  {money(line.lineTotal, plan.currency, locale)}
                </p>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2">
                {(["accepted", "declined"] as const).map((decision) => (
                  <button
                    key={decision}
                    type="button"
                    aria-pressed={choice?.decision === decision}
                    className={`rounded-lg border px-3 py-2 text-sm font-medium ${
                      choice?.decision === decision
                        ? decision === "accepted"
                          ? "border-teal-600 bg-teal-50 text-teal-800"
                          : "border-gray-700 bg-gray-100 text-gray-900"
                        : "border-gray-300 bg-white text-gray-700"
                    }`}
                    onClick={() =>
                      setDecisions((current) => ({
                        ...current,
                        [line.id]: {
                          ...(current[line.id] ?? {
                            acceptedQuantity: line.offeredQuantity,
                            declineReason: "",
                          }),
                          decision,
                        },
                      }))
                    }
                  >
                    {decision === "accepted"
                      ? isAr
                        ? "قبول"
                        : "Accept"
                      : isAr
                        ? "رفض"
                        : "Decline"}
                  </button>
                ))}
              </div>
              {choice?.decision === "accepted" ? (
                <label className="mt-3 block text-sm text-gray-700">
                  {isAr
                    ? `الكمية المقبولة (الحد الأقصى ${quantity(line.offeredQuantity, locale)})`
                    : `Accepted quantity (maximum ${quantity(line.offeredQuantity, locale)})`}
                  <input
                    inputMode="decimal"
                    aria-invalid={quantityInvalid}
                    aria-describedby={quantityInvalid ? quantityErrorId : undefined}
                    value={choice.acceptedQuantity}
                    onChange={(event) =>
                      setDecisions((current) => ({
                        ...current,
                        [line.id]: {
                          ...current[line.id]!,
                          acceptedQuantity: event.target.value,
                        },
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2"
                  />
                  {quantityInvalid ? (
                    <span id={quantityErrorId} className="mt-1 block text-xs text-red-600">
                      {isAr
                        ? `أدخل كمية أكبر من صفر ولا تتجاوز ${quantity(line.offeredQuantity, locale)}.`
                        : `Enter a quantity greater than 0 and no more than ${quantity(line.offeredQuantity, locale)}.`}
                    </span>
                  ) : null}
                </label>
              ) : null}
              {choice?.decision === "declined" ? (
                <label className="mt-3 block text-sm text-gray-700">
                  {isAr ? "السبب (اختياري)" : "Reason (optional)"}
                  <input
                    maxLength={2_000}
                    value={choice.declineReason}
                    onChange={(event) =>
                      setDecisions((current) => ({
                        ...current,
                        [line.id]: {
                          ...current[line.id]!,
                          declineReason: event.target.value,
                        },
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2"
                  />
                </label>
              ) : null}
            </fieldset>
          );
        })}
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-4">
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between">
            <dt className="text-gray-600">{isAr ? "المجموع الفرعي" : "Subtotal"}</dt>
            <dd>{money(plan.subtotal, plan.currency, locale)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-gray-600">{isAr ? "الضريبة" : "Tax"}</dt>
            <dd>{money(plan.tax, plan.currency, locale)}</dd>
          </div>
          <div className="flex justify-between border-t pt-2 font-semibold">
            <dt>{isAr ? "إجمالي العرض" : "Total offered"}</dt>
            <dd>{money(plan.total, plan.currency, locale)}</dd>
          </div>
          {anyAccepted ? (
            <div className="flex justify-between pt-1 text-teal-800">
              <dt>
                {isAr
                  ? "قيمة البنود المقبولة (قبل الضريبة)"
                  : "Accepted items (before tax)"}
              </dt>
              <dd className="tabular-nums">
                {money(acceptedSubtotal, plan.currency, locale)}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>

      {submitError ? (
        <p role="alert" className="text-sm text-red-600">
          {submitError}
        </p>
      ) : null}
      <button
        type="button"
        disabled={!canContinue || submitting}
        onClick={() => void continueToSignature()}
        className="w-full rounded-lg bg-teal-600 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting ? (
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {isAr ? "جارٍ حفظ القرارات…" : "Saving decisions…"}
          </span>
        ) : isAr ? (
          "المتابعة إلى التوقيع"
        ) : (
          "Continue to signature"
        )}
      </button>
      <p className="text-center text-xs text-gray-500">
        {isAr
          ? "تسجّل هذه الخطوة اختياراتك فقط، ولا تخصم أي مبلغ ولا تحجز موعدًا."
          : "This step records your choices. It does not charge you or schedule care."}
      </p>
    </div>
  );
}

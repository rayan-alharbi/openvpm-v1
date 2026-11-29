"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatDateTime, useTranslation } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";

const EMPTY_UUID = "00000000-0000-4000-8000-000000000000";
const QUEUE_LIMIT = 25;
const WITHHELD_PHONE_LIKE_OPERATIONAL_ID = "[withheld: phone-like identifier]";
const PROVIDER_SUPPORT_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9_.:/#-]{2,254}$/;

type AttemptSelection = {
  practiceId: string;
  attemptId: string;
  classification:
    | "missing_provider_result"
    | "outcome_unknown"
    | "terminal_projection_pending";
};

type DeliverySelection = {
  eventId: string;
  queueReason:
    | "identity_conflict"
    | "unmatched"
    | "unknown_status"
    | "projection_miss";
  pendingHistoryId: string | null;
};

type ProviderEventSelection = {
  eventId: string;
  conflictId: string | null;
  practiceId: string | null;
  locationId: string | null;
  provider: string;
  kind: "inbound" | "delivery" | "a2p";
  state:
    | "pending"
    | "retry"
    | "blocked_recovery"
    | "quarantined"
    | "identity_conflict";
  lastErrorCode: string | null;
};

type ProviderEventResolution =
  | "authoritative_projection"
  | "conservative_opt_out"
  | "carrier_state_reconciled"
  | "provider_attested_no_projection";

type ProviderSupportReason =
  | "provider_support_invalid_callback"
  | "provider_support_duplicate_callback";

type AttemptOutcome = "accepted" | "definite_failure";
type DeliveryClassification = "sent" | "failed" | "delivered";
type DeliveryReason =
  | "exact_attribution_retry"
  | "provider_portal_status_review"
  | "projection_repair"
  | "identity_conflict_review"
  | "unmatched_evidence_review";

const selectClassName =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50";

function operationId() {
  return window.crypto.randomUUID();
}

function formatTimestamp(
  value: Date | string | null | undefined,
  locale: string,
) {
  return formatDateTime(value, locale);
}

// Arabic display labels for enum values shown in this console. Values sent
// to the server are unchanged; unknown values fall back to the raw value.
const ENUM_LABELS_AR: Record<string, string> = {
  inbound: "وارد",
  delivery: "تسليم",
  a2p: "تسجيل A2P",
  pending: "قيد الانتظار",
  retry: "إعادة المحاولة",
  blocked_recovery: "استرداد محظور",
  quarantined: "معزول",
  identity_conflict: "تعارض هوية",
  missing_provider_result: "نتيجة المزوّد مفقودة",
  outcome_unknown: "النتيجة مجهولة",
  terminal_projection_pending: "الإسقاط النهائي معلّق",
  unmatched: "غير مطابق",
  unknown_status: "حالة مجهولة",
  projection_miss: "إسقاط مفقود",
  accepted: "مقبول",
  definite_failure: "إخفاق مؤكد",
  sent: "مُرسل",
  failed: "فشل",
  delivered: "تم التسليم",
  authoritative_projection: "إسقاط موثوق",
  conservative_opt_out: "إلغاء اشتراك احترازي",
  carrier_state_reconciled: "مطابقة حالة المشغّل",
  provider_attested_no_projection: "بلا إسقاط بإقرار المزوّد",
  exact_attribution_retry: "إعادة محاولة الإسناد الدقيق",
  provider_portal_status_review: "مراجعة الحالة في بوابة المزوّد",
  projection_repair: "إصلاح الإسقاط",
  identity_conflict_review: "مراجعة تعارض الهوية",
  unmatched_evidence_review: "مراجعة الأدلة غير المطابقة",
  reconciliation: "تسوية",
  provider_result: "نتيجة المزوّد",
};

function label(value: string | null | undefined, isAr = false) {
  if (!value) return "—";
  if (isAr && ENUM_LABELS_AR[value]) return ENUM_LABELS_AR[value];
  return value.replaceAll("_", " ");
}

function looksLikePhoneNumber(value: string) {
  return /^\+?\d[\d ().-]{6,18}$/.test(value.trim());
}

function safeProviderEvidenceId(value: string | null | undefined) {
  if (!value) return "—";
  return looksLikePhoneNumber(value)
    ? WITHHELD_PHONE_LIKE_OPERATIONAL_ID
    : value;
}

function providerEventResolutionOptions(
  selection: ProviderEventSelection | null,
  isAr = false,
): Array<{ value: ProviderEventResolution; text: string }> {
  if (!selection) return [];
  const isConflict = Boolean(selection.conflictId);
  if (!isConflict && selection.state !== "quarantined") return [];
  if (selection.kind === "inbound") {
    if (isConflict) {
      return selection.practiceId && selection.locationId
        ? [
            {
              value: "conservative_opt_out",
              text: isAr
          ? "إلغاء اشتراك احترازي لأدلة واردة متعارضة"
          : "Conservative opt-out for conflicting inbound evidence",
            },
          ]
        : [];
    }
    if (!selection.practiceId || !selection.locationId) return [];
    const options: Array<{
      value: ProviderEventResolution;
      text: string;
    }> = [
      {
        value: "authoritative_projection",
        text: isAr
          ? "إصلاح إسقاط الوارد والتحقق منه"
          : "Repair and verify inbound projection",
      },
    ];
    if (
      selection.practiceId &&
      selection.locationId &&
      (selection.lastErrorCode === "sender_identity_drift" ||
        selection.lastErrorCode === "immutable_attribution_drift")
    ) {
      options.push({
        value: "conservative_opt_out",
        text: isAr
          ? "إلغاء اشتراك احترازي بعد انحراف هوية المُرسل"
          : "Conservative opt-out after sender identity drift",
      });
    }
    return options;
  }
  if (selection.kind === "a2p") {
    return selection.practiceId
      ? [
          {
            value: "carrier_state_reconciled",
            text: isAr
          ? "قراءة حالة المشغّل الحالية ومطابقتها"
          : "Read back and reconcile current carrier state",
          },
        ]
      : [];
  }
  return [
    ...(selection.practiceId
      ? [
          {
            value: "authoritative_projection" as const,
            text: isAr
          ? "إصلاح إسقاط التسليم والتحقق منه"
          : "Repair and verify delivery projection",
          },
        ]
      : []),
    {
      value: "provider_attested_no_projection",
      text: isAr
          ? "استدعاء غير صالح أو مكرر بإقرار المزوّد"
          : "Provider-attested invalid or duplicate callback",
    },
  ];
}

function EvidenceId({
  label: idLabel,
  value,
}: {
  label: string;
  value: string | null;
}) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {idLabel}
      </dt>
      <dd className="mt-0.5 break-all font-mono text-xs">{value ?? "—"}</dd>
    </div>
  );
}

function QueueError({ children }: { children: string }) {
  return (
    <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
      {children}
    </div>
  );
}

function ActionNotice({
  message,
  error,
}: {
  message: string | null;
  error: string | null;
}) {
  if (!message && !error) return null;
  return (
    <div
      role="status"
      className={`mt-3 rounded-md border px-3 py-2 text-sm ${
        error
          ? "border-destructive/30 bg-destructive/5 text-destructive"
          : "border-green-200 bg-green-50 text-green-900"
      }`}
    >
      {error ?? message}
    </div>
  );
}

function deliveryReasons(
  queueReason: DeliverySelection["queueReason"],
  isAr = false,
): Array<{ value: DeliveryReason; text: string }> {
  if (queueReason === "identity_conflict") {
    return [
      {
        value: "identity_conflict_review",
        text: isAr
          ? "عزل تعارض الهوية المحدد بعد المراجعة"
          : "Quarantine exact identity conflict after review",
      },
    ];
  }
  if (queueReason === "unmatched") {
    return [
      {
        value: "unmatched_evidence_review",
        text: isAr
          ? "عزل الأدلة غير المطابقة المحددة بعد المراجعة"
          : "Quarantine exact unmatched evidence after review",
      },
    ];
  }
  return [
    {
      value: "exact_attribution_retry",
      text: isAr
          ? "إعادة محاولة الإسناد والإسقاط الدقيقين"
          : "Retry exact attribution and projection",
    },
    {
      value: "projection_repair",
      text: isAr
          ? "إصلاح إسقاط مفقود مُتحقق منه"
          : "Repair a verified projection miss",
    },
    {
      value: "provider_portal_status_review",
      text: isAr
          ? "تسجيل حالة مُتحقق منها في بوابة المزوّد"
          : "Record status verified in provider portal",
    },
  ];
}

export function SmsRecoveryConsole() {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const attemptQueue = trpc.admin.smsSendAttemptQueue.useQuery(
    { staleMinutes: 15, limit: QUEUE_LIMIT },
    { retry: false },
  );
  const deliveryQueue = trpc.admin.smsDeliveryEventQueue.useQuery(
    { staleMinutes: 60, limit: QUEUE_LIMIT },
    { retry: false },
  );
  const providerEventQueue = trpc.admin.smsProviderEventQueue.useQuery(
    { limit: QUEUE_LIMIT },
    { retry: false },
  );
  const [attemptSelection, setAttemptSelection] =
    useState<AttemptSelection | null>(null);
  const [deliverySelection, setDeliverySelection] =
    useState<DeliverySelection | null>(null);
  const [providerEventSelection, setProviderEventSelection] =
    useState<ProviderEventSelection | null>(null);
  const [providerEventResolution, setProviderEventResolution] = useState<
    ProviderEventResolution | ""
  >("");
  const [providerEventOperationId, setProviderEventOperationId] = useState<
    string | null
  >(null);
  const [providerEventReviewed, setProviderEventReviewed] = useState(false);
  const [providerSupportReference, setProviderSupportReference] = useState("");
  const [providerSupportReason, setProviderSupportReason] = useState<
    ProviderSupportReason | ""
  >("");
  const [providerAttestationConfirmed, setProviderAttestationConfirmed] =
    useState(false);
  const [attemptOutcome, setAttemptOutcome] = useState<AttemptOutcome | "">("");
  const [attemptEvidence, setAttemptEvidence] = useState("");
  const [providerMessageId, setProviderMessageId] = useState("");
  const [attemptReviewed, setAttemptReviewed] = useState(false);
  const [attemptReconciliationId, setAttemptReconciliationId] = useState<
    string | null
  >(null);
  const [resendId, setResendId] = useState<string | null>(null);
  const [resendReviewed, setResendReviewed] = useState(false);
  const [resendCompleted, setResendCompleted] = useState(false);
  const [deliveryReason, setDeliveryReason] = useState<DeliveryReason | "">("");
  const [deliveryClassification, setDeliveryClassification] = useState<
    DeliveryClassification | ""
  >("");
  const [deliveryReviewed, setDeliveryReviewed] = useState(false);
  const [deliveryReconciliationId, setDeliveryReconciliationId] = useState<
    string | null
  >(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const attemptDetail = trpc.admin.smsSendAttempt.useQuery(
    {
      practiceId: attemptSelection?.practiceId ?? EMPTY_UUID,
      attemptId: attemptSelection?.attemptId ?? EMPTY_UUID,
    },
    { enabled: Boolean(attemptSelection), retry: false },
  );
  const deliveryDetail = trpc.admin.smsDeliveryEventDetail.useQuery(
    {
      deliveryEventId: deliverySelection?.eventId ?? EMPTY_UUID,
      historyLimit: 100,
    },
    { enabled: Boolean(deliverySelection), retry: false },
  );
  const providerEventResolutionHistory =
    trpc.admin.smsProviderEventResolutionHistory.useQuery(
      { limit: QUEUE_LIMIT },
      { retry: false },
    );

  const effectiveAttemptEvent = useMemo(() => {
    const events = attemptDetail.data?.events ?? [];
    return (
      events.find((event) => event.kind === "reconciliation") ??
      events.find((event) => event.kind === "provider_result") ??
      null
    );
  }, [attemptDetail.data?.events]);
  const backendConfirmedFailure =
    effectiveAttemptEvent?.outcome === "definite_failure";

  const refreshQueues = () => {
    void Promise.all([
      utils.admin.smsSendAttemptQueue.invalidate(),
      utils.admin.smsDeliveryEventQueue.invalidate(),
      utils.admin.smsProviderEventQueue.invalidate(),
      utils.admin.smsProviderEventResolutionHistory.invalidate(),
      utils.admin.smsOperationsHealth.invalidate(),
    ]);
  };

  const reconcileAttempt = trpc.admin.reconcileSmsSendAttempt.useMutation({
    onSuccess: (result, variables) => {
      const expectedRecorded =
        result.attemptId === variables.attemptId &&
        result.outcome === variables.outcome;
      if (!expectedRecorded) {
        setActionError(
          isAr
            ? "لم يؤكد الخادم النتيجة المراجَعة. لم يُفعَّل أي إعادة إرسال."
            : "The backend did not confirm the reviewed outcome. No resend is enabled.",
        );
      } else {
        setActionError(null);
        setActionMessage(
          variables.outcome === "definite_failure"
            ? isAr
              ? "سُجّل الإخفاق المؤكد. جارٍ تحديث سجل المحاولة غير القابل للتعديل قبل تفعيل إعادة الإرسال."
              : "Definite failure recorded. Refreshing the immutable attempt history before resend is enabled."
            : isAr
              ? "سُجّل قبول المزوّد وأُسقط من الأدلة المراجَعة."
              : "Provider acceptance recorded and projected from the reviewed evidence.",
        );
        setAttemptReviewed(false);
        setAttemptReconciliationId(operationId());
      }
      void utils.admin.smsSendAttempt.invalidate({
        practiceId: variables.practiceId,
        attemptId: variables.attemptId,
      });
      refreshQueues();
    },
    onError: (error) => {
      setActionMessage(null);
      setActionError(error.message);
    },
  });
  const resendAttempt = trpc.admin.resendSmsSendAttempt.useMutation({
    onSuccess: (result, variables) => {
      const newAttemptRecorded =
        Boolean(result.attemptId) && result.attemptId !== variables.attemptId;
      setResendCompleted(newAttemptRecorded);
      setActionError(
        newAttemptRecorded
          ? null
          : "error" in result
            ? (result.error ??
              (isAr ? "تم حظر إعادة الإرسال." : "Resend was blocked."))
            : isAr
              ? "تم حظر إعادة الإرسال."
              : "Resend was blocked.",
      );
      setActionMessage(
        newAttemptRecorded
          ? result.success
            ? isAr
              ? `قُبلت إعادة الإرسال الصريحة كمحاولة جديدة ${result.attemptId}.`
              : `Explicit resend accepted as new attempt ${result.attemptId}.`
            : isAr
              ? `أنشأت إعادة الإرسال الصريحة المحاولة ${result.attemptId}؛ نتيجة المزوّد: ${label(result.outcome, true)}.`
              : `Explicit resend created attempt ${result.attemptId}; provider outcome: ${label(result.outcome)}.`
          : null,
      );
      refreshQueues();
    },
    onError: (error) => {
      setActionMessage(null);
      setActionError(error.message);
    },
  });
  const reconcileDelivery = trpc.admin.reconcileSmsDeliveryEvent.useMutation({
    onSuccess: (result) => {
      setActionError(null);
      setActionMessage(
        isAr
          ? `تمت تسوية أدلة التسليم بوصفها ${label(result.classification, true)} (${label(result.result, true)}).`
          : `Delivery evidence reconciled as ${label(result.classification)} (${label(result.result)}).`,
      );
      setDeliveryReviewed(false);
      setDeliveryReconciliationId(operationId());
      if (deliverySelection) {
        void utils.admin.smsDeliveryEventDetail.invalidate({
          deliveryEventId: deliverySelection.eventId,
          historyLimit: 100,
        });
      }
      refreshQueues();
    },
    onError: (error) => {
      setActionMessage(null);
      setActionError(error.message);
    },
  });
  const resolveProviderEvent = trpc.admin.resolveSmsProviderEvent.useMutation({
    onSuccess: (result) => {
      setActionError(null);
      setActionMessage(
        isAr
          ? `سُجّلت أدلة ${label(result.resolution, true)} المدققة (${result.duplicate ? "موجودة مسبقًا" : "جديدة"}) لحادثة المزوّد المحددة.`
          : `${result.duplicate ? "Existing" : "New"} audited ${label(result.resolution)} evidence is recorded for the exact provider incident.`,
      );
      setProviderEventReviewed(false);
      setProviderAttestationConfirmed(false);
      setProviderEventOperationId(operationId());
      refreshQueues();
    },
    onError: (error) => {
      setActionMessage(null);
      setActionError(error.message);
    },
  });
  const reconcileProviderA2p =
    trpc.admin.reconcileMessagingRegistration.useMutation({
      onSuccess: (result) => {
        setActionError(null);
        setActionMessage(
          isAr
            ? `تمت قراءة حالة المشغّل الحالية و${result.resolutionId ? "سُجّلت أدلة معالجة مدققة" : "سُجّلت أدلة تسوية"}.`
            : `Current carrier state was read back and ${result.resolutionId ? "audited resolution evidence was recorded" : "reconciliation evidence was recorded"}.`,
        );
        setProviderEventReviewed(false);
        setProviderEventOperationId(operationId());
        refreshQueues();
      },
      onError: (error) => {
        setActionMessage(null);
        setActionError(error.message);
      },
    });

  const selectAttempt = (selection: AttemptSelection) => {
    setAttemptSelection(selection);
    setDeliverySelection(null);
    setProviderEventSelection(null);
    setAttemptOutcome("");
    setAttemptEvidence("");
    setProviderMessageId("");
    setAttemptReviewed(false);
    setAttemptReconciliationId(operationId());
    setResendId(operationId());
    setResendReviewed(false);
    setResendCompleted(false);
    setActionMessage(null);
    setActionError(null);
  };

  const selectDelivery = (selection: DeliverySelection) => {
    setDeliverySelection(selection);
    setAttemptSelection(null);
    setProviderEventSelection(null);
    setDeliveryReason("");
    setDeliveryClassification("");
    setDeliveryReviewed(false);
    setDeliveryReconciliationId(operationId());
    setActionMessage(null);
    setActionError(null);
  };

  const selectProviderEvent = (selection: ProviderEventSelection) => {
    setProviderEventSelection(selection);
    setAttemptSelection(null);
    setDeliverySelection(null);
    setProviderEventResolution("");
    setProviderEventOperationId(operationId());
    setProviderEventReviewed(false);
    setProviderSupportReference("");
    setProviderSupportReason("");
    setProviderAttestationConfirmed(false);
    setActionMessage(null);
    setActionError(null);
  };

  const terminalProjectionOutcome =
    attemptSelection?.classification === "terminal_projection_pending" &&
    (effectiveAttemptEvent?.outcome === "accepted" ||
      effectiveAttemptEvent?.outcome === "definite_failure")
      ? effectiveAttemptEvent.outcome
      : null;
  const reviewedAttemptOutcome = terminalProjectionOutcome || attemptOutcome;
  const reviewedProviderMessageId =
    terminalProjectionOutcome === "accepted"
      ? (effectiveAttemptEvent?.providerMessageId ?? "")
      : providerMessageId.trim();
  const providerIdLooksSensitive =
    reviewedProviderMessageId === WITHHELD_PHONE_LIKE_OPERATIONAL_ID ||
    looksLikePhoneNumber(reviewedProviderMessageId);
  const canReconcileAttempt = Boolean(
    attemptSelection &&
    attemptDetail.data &&
    attemptReconciliationId &&
    reviewedAttemptOutcome &&
    attemptEvidence &&
    attemptReviewed &&
    (reviewedAttemptOutcome !== "accepted" ||
      (reviewedProviderMessageId && !providerIdLooksSensitive)) &&
    !reconcileAttempt.isPending,
  );

  const deliveryReasonOptions = deliverySelection
    ? deliveryReasons(deliverySelection.queueReason, isAr)
    : [];
  const reviewedHistory =
    deliverySelection?.pendingHistoryId && deliveryDetail.data
      ? deliveryDetail.data.history.find(
          (history) => history.id === deliverySelection.pendingHistoryId,
        )
      : null;
  const quarantineReason =
    deliveryReason === "identity_conflict_review" ||
    deliveryReason === "unmatched_evidence_review";
  const exactQuarantineEvidence =
    deliveryReason === "identity_conflict_review"
      ? reviewedHistory?.result === "ambiguous"
      : deliveryReason === "unmatched_evidence_review"
        ? reviewedHistory?.result === "unmatched"
        : !deliverySelection?.pendingHistoryId;
  const canReconcileDelivery = Boolean(
    deliverySelection &&
    deliveryDetail.data &&
    deliveryReconciliationId &&
    deliveryReason &&
    deliveryReviewed &&
    exactQuarantineEvidence &&
    !deliveryDetail.data.truncated &&
    (deliveryReason !== "provider_portal_status_review" ||
      deliveryClassification) &&
    !reconcileDelivery.isPending,
  );
  const providerEventResolutionOptionsForSelection =
    providerEventResolutionOptions(providerEventSelection, isAr);
  const providerSupportReferenceInvalid = Boolean(
    providerSupportReference &&
    (!PROVIDER_SUPPORT_REFERENCE.test(providerSupportReference) ||
      looksLikePhoneNumber(providerSupportReference)),
  );
  const providerAttestationReady =
    providerEventResolution !== "provider_attested_no_projection" ||
    (providerSupportReference.trim().length >= 3 &&
      !providerSupportReferenceInvalid &&
      Boolean(providerSupportReason) &&
      providerAttestationConfirmed);
  const canResolveProviderEvent = Boolean(
    providerEventSelection &&
    providerEventOperationId &&
    providerEventResolution &&
    providerEventReviewed &&
    providerAttestationReady &&
    !resolveProviderEvent.isPending &&
    !reconcileProviderA2p.isPending,
  );

  return (
    <section className="mt-6 rounded-lg border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-muted-foreground">
            <ShieldCheck className="h-4 w-4" />
            <span className="text-sm">
              {isAr ? "استرداد أدلة الرسائل النصية" : "SMS evidence recovery"}
            </span>
          </div>
          <p className="mt-2 max-w-3xl text-xs text-muted-foreground">
            {isAr
              ? "أدلة تشغيلية محدودة فقط مرتّبة من الأقدم. لا تُعرض هنا أبدًا أرقام الهواتف أو نصوص الرسائل أو حمولات المزوّد النصية أو المعلومات الصحية المحمية للعيادة. تتطلب كل عملية كتابة مراجعة دقيقة للسجل ومفتاح عملية UUID جديدًا."
              : "Bounded, oldest-first operational evidence only. Phone numbers, message bodies, free-text provider payloads, and clinic PHI are never rendered here. Every write requires exact history review and a fresh UUID operation key."}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={
            attemptQueue.isFetching ||
            deliveryQueue.isFetching ||
            providerEventQueue.isFetching
          }
          onClick={refreshQueues}
        >
          <RefreshCw className="me-2 h-4 w-4" />
          {isAr ? "تحديث الأدلة" : "Refresh evidence"}
        </Button>
      </div>

      <ActionNotice message={actionMessage} error={actionError} />

      <div className="mt-5">
        <h3 className="text-sm font-semibold">
          {isAr ? "إسقاط أحداث المزوّد" : "Provider-event projection"}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {isAr
            ? "حالة دورة حياة منقّحة فقط. لا تغادر نصوص الرسائل وأرقام الهواتف وتفاصيل المزوّد الخام حدود الخادم أبدًا."
            : "Redacted lifecycle state only. Message bodies, phone numbers, and raw provider detail never leave the server boundary."}
        </p>
        {providerEventQueue.error ? (
          <QueueError>
            {isAr
              ? "تعذّر تحميل قائمة إسقاط أحداث المزوّد."
              : "Could not load the provider-event projection queue."}
          </QueueError>
        ) : providerEventQueue.data ? (
          <>
            <p className="mt-2 text-xs text-muted-foreground">
              {isAr
                ? `قيد الانتظار ${providerEventQueue.data.counts.pending} · إعادة المحاولة ${providerEventQueue.data.counts.retry} · استرداد محظور ${providerEventQueue.data.counts.blockedRecovery} · معزول ${providerEventQueue.data.counts.quarantined} · تعارضات الهوية ${providerEventQueue.data.counts.conflicts} · متقادم ${providerEventQueue.data.counts.stale}`
                : `Pending ${providerEventQueue.data.counts.pending} · retry ${providerEventQueue.data.counts.retry} · recovery-blocked ${providerEventQueue.data.counts.blockedRecovery} · quarantined ${providerEventQueue.data.counts.quarantined} · identity conflicts ${providerEventQueue.data.counts.conflicts} · stale ${providerEventQueue.data.counts.stale}`}
            </p>
            <div className="mt-3 overflow-x-auto rounded-md border border-border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                    <th className="px-3 py-2 font-medium">{isAr ? "وقت الاستلام" : "Received"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "العيادة / الفرع" : "Clinic / location"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "النوع / الحالة" : "Kind / state"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "الأدلة المنقّحة" : "Redacted evidence"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "الإجراء" : "Action"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {providerEventQueue.data.items.map((item, index) => (
                    <tr
                      key={`${item.eventId}:${item.conflictId ?? item.state}:${index}`}
                    >
                      <td className="px-3 py-2 align-top">
                        <p>{formatTimestamp(item.receivedAt, locale)}</p>
                        {item.stale ? (
                          <p className="text-xs font-medium text-amber-700">
                            {isAr ? "متقادم" : "Stale"}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 align-top">
                        <p>{item.practiceName}</p>
                        <p className="text-xs text-muted-foreground">
                          {item.locationName ??
                            (isAr
                              ? "على مستوى العيادة / غير محدد"
                              : "Practice-wide / unresolved")}
                        </p>
                      </td>
                      <td className="px-3 py-2 align-top capitalize">
                        {label(item.kind, isAr)} · {label(item.state, isAr)}
                        <p className="text-xs text-muted-foreground">
                          {item.provider} · {isAr ? "المحاولة" : "attempt"}{" "}
                          {item.attemptCount}
                        </p>
                      </td>
                      <td className="px-3 py-2 align-top">
                        <p className="break-all font-mono text-xs">
                          {isAr ? "الحدث" : "event"} {item.eventId}
                        </p>
                        {item.conflictId ? (
                          <p className="mt-1 break-all font-mono text-xs">
                            {isAr ? "التعارض" : "conflict"} {item.conflictId}
                          </p>
                        ) : null}
                        <p className="mt-1 text-xs text-muted-foreground">
                          {isAr ? "السبب" : "reason"} {item.lastErrorCode ?? "—"}
                        </p>
                      </td>
                      <td className="px-3 py-2 align-top">
                        {providerEventResolutionOptions({
                          eventId: item.eventId,
                          conflictId: item.conflictId,
                          practiceId: item.practiceId,
                          locationId: item.locationId,
                          provider: item.provider,
                          kind: item.kind,
                          state: item.state,
                          lastErrorCode: item.lastErrorCode,
                        }).length ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              selectProviderEvent({
                                eventId: item.eventId,
                                conflictId: item.conflictId,
                                practiceId: item.practiceId,
                                locationId: item.locationId,
                                provider: item.provider,
                                kind: item.kind,
                                state: item.state,
                                lastErrorCode: item.lastErrorCode,
                              })
                            }
                          >
                            {isAr ? "مراجعة الحادثة" : "Review incident"}
                            <ChevronRight className="ms-1 h-4 w-4 rtl:rotate-180" />
                          </Button>
                        ) : (
                          <span className="text-xs font-medium text-amber-700">
                            {isAr
                              ? "يلزم إسقاط أو إسناد"
                              : "Projection or attribution required"}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {providerEventQueue.data.items.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-3 py-6 text-center text-muted-foreground"
                      >
                        {isAr
                          ? "لا توجد أحداث مزوّد تحتاج إسقاطًا أو مراجعة من المشغّل."
                          : "No provider events need projection or operator review."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            {providerEventQueue.data.truncated ? (
              <p className="mt-2 text-xs font-medium text-amber-700">
                {isAr
                  ? "القائمة محدودة. عالج أقدم العناصر ثم حدّث."
                  : "Queue is bounded. Resolve the oldest items, then refresh."}
              </p>
            ) : null}
          </>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {isAr ? "جارٍ تحميل أدلة أحداث المزوّد…" : "Loading provider-event evidence…"}
          </p>
        )}
      </div>

      {providerEventSelection ? (
        <div className="mt-6 rounded-md border border-amber-300 bg-amber-50 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold text-amber-950">
                {isAr ? "حادثة حدث المزوّد المحددة" : "Exact provider-event incident"}
              </h3>
              <p className="mt-1 break-all font-mono text-xs text-amber-900">
                {isAr ? "الحدث" : "event"} {providerEventSelection.eventId}
              </p>
              {providerEventSelection.conflictId ? (
                <p className="mt-1 break-all font-mono text-xs text-amber-900">
                  {isAr ? "التعارض" : "conflict"} {providerEventSelection.conflictId}
                </p>
              ) : null}
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setProviderEventSelection(null)}
            >
              {isAr ? "إغلاق" : "Close"}
            </Button>
          </div>
          <p className="mt-3 text-xs text-amber-950">
            {isAr
              ? `${label(providerEventSelection.kind, true)} · ${providerEventSelection.provider} · ${label(providerEventSelection.state, true)} · السبب ${providerEventSelection.lastErrorCode ?? "—"}. تُعرض فقط الأوضاع المسموح بها لهذه الحادثة تحديدًا. يعيد الخادم القفل ويتحقق من الإسناد والأدلة مجددًا قبل تسجيل أي معالجة.`
              : `${label(providerEventSelection.kind)} · ${providerEventSelection.provider} · ${label(providerEventSelection.state)} · reason ${providerEventSelection.lastErrorCode ?? "—"}. Only modes permitted for this exact incident are shown. The backend re-locks and revalidates attribution and evidence before recording a resolution.`}
          </p>
          <label className="mt-4 block text-xs font-medium text-amber-950">
            {isAr ? "المعالجة المدققة" : "Audited resolution"}
            <select
              className={`${selectClassName} mt-1 bg-background`}
              value={providerEventResolution}
              onChange={(event) => {
                setProviderEventResolution(
                  event.target.value as ProviderEventResolution | "",
                );
                setProviderEventReviewed(false);
                setProviderAttestationConfirmed(false);
              }}
            >
              <option value="">
                {isAr ? "اختر معالجة مسموحًا بها" : "Choose an allowed resolution"}
              </option>
              {providerEventResolutionOptionsForSelection.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.text}
                </option>
              ))}
            </select>
          </label>

          {providerEventResolution === "carrier_state_reconciled" ? (
            <p className="mt-3 rounded-md border border-amber-300 bg-background px-3 py-2 text-xs text-amber-950">
              {isAr
                ? "يُجري هذا قراءة حالية لحالة المشغّل أثناء قفل الاسترداد للعيادة المحددة، ويضيف أدلة التسجيل تحت معرّف UUID لهذه العملية، ويُبقي المُرسل معطّلاً حتى تنجح فحوص الجاهزية المعتادة."
                : "This performs a current carrier readback while the exact clinic is recovery-locked, appends registration evidence under this operation UUID, and keeps the sender disabled until ordinary readiness checks pass."}
            </p>
          ) : null}

          {providerEventResolution === "provider_attested_no_projection" ? (
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <label className="text-xs font-medium text-amber-950">
                {isAr
                  ? "تذكرة/مرجع دعم المزوّد"
                  : "Provider support ticket/reference"}
                <Input
                  className="mt-1 bg-background font-mono"
                  value={providerSupportReference}
                  maxLength={255}
                  autoComplete="off"
                  aria-invalid={providerSupportReferenceInvalid}
                  placeholder="TICKET-12345"
                  onChange={(event) => {
                    setProviderSupportReference(event.target.value);
                    setProviderAttestationConfirmed(false);
                  }}
                />
              </label>
              <label className="text-xs font-medium text-amber-950">
                {isAr ? "النتيجة المؤكدة من المزوّد" : "Provider-supported finding"}
                <select
                  className={`${selectClassName} mt-1 bg-background`}
                  value={providerSupportReason}
                  onChange={(event) => {
                    setProviderSupportReason(
                      event.target.value as ProviderSupportReason | "",
                    );
                    setProviderAttestationConfirmed(false);
                  }}
                >
                  <option value="">
                    {isAr ? "اختر نتيجة المزوّد" : "Choose provider finding"}
                  </option>
                  <option value="provider_support_invalid_callback">
                    {isAr
                      ? "استدعاء غير صالح؛ بلا إسقاط على العيادة"
                      : "Invalid callback; no tenant projection"}
                  </option>
                  <option value="provider_support_duplicate_callback">
                    {isAr
                      ? "استدعاء مكرر؛ بلا إسقاط جديد على العيادة"
                      : "Duplicate callback; no new tenant projection"}
                  </option>
                </select>
              </label>
              {providerSupportReferenceInvalid ? (
                <p className="text-xs font-medium text-destructive md:col-span-2">
                  {isAr
                    ? "لا يمكن استخدام قيم تشبه أرقام الهواتف كأدلة دعم من المزوّد."
                    : "Phone-like values cannot be used as provider support evidence."}
                </p>
              ) : null}
              <label className="flex items-start gap-2 text-xs text-amber-950 md:col-span-2">
                <Checkbox
                  checked={providerAttestationConfirmed}
                  onChange={(event) =>
                    setProviderAttestationConfirmed(event.target.checked)
                  }
                />
                <span>
                  {isAr
                    ? "أُقرّ صراحةً بأن دعم المزوّد تحقق من أن استدعاء التسليم هذا تحديدًا لا يتطلب إسقاطًا على العيادة، وأن المرجع لا يحتوي على رقم هاتف أو رسالة أو اسم عميل أو معلومات صحية محمية."
                    : "I explicitly attest that provider support verified this exact delivery callback requires no tenant projection, and the reference contains no phone number, message, client name, or PHI."}
                </span>
              </label>
            </div>
          ) : null}

          <label className="mt-4 flex items-start gap-2 text-xs text-amber-950">
            <Checkbox
              checked={providerEventReviewed}
              onChange={(event) =>
                setProviderEventReviewed(event.target.checked)
              }
            />
            <span>
              {isAr
                ? `اخترت هذا الحدث تحديدًا${providerEventSelection.conflictId ? " والتعارض" : ""}، وراجعت حالة الحادثة المنقّحة، وأفهم أن ذلك يضيف أدلة معالجة لا يمكن تعديلها. مراجعة التعارض وحدها لا تُغلق الحادثة.`
                : `I selected this exact event${providerEventSelection.conflictId ? " and conflict" : ""}, reviewed the redacted incident state, and understand this appends immutable resolution evidence. Conflict review alone does not clear the incident.`}
            </span>
          </label>
          <p className="mt-3 break-all font-mono text-[11px] text-amber-900">
            {isAr ? "معرّف UUID للمعالجة: " : "Resolution UUID: "}
            {providerEventOperationId}
          </p>
          <Button
            type="button"
            className="mt-3"
            disabled={!canResolveProviderEvent}
            onClick={async () => {
              if (
                !providerEventOperationId ||
                !providerEventResolution ||
                !providerEventSelection
              ) {
                return;
              }
              if (
                !(await confirm({
                  title: isAr
                    ? "تطبيق المعالجة على حدث المزوّد؟"
                    : "Apply provider event resolution?",
                  description: isAr
                    ? `سيتم تطبيق ${label(providerEventResolution, true)} على حدث المزوّد ${providerEventSelection.eventId}${providerEventSelection.conflictId ? ` والتعارض ${providerEventSelection.conflictId}` : ""}. تُضاف أدلة مدققة لا يمكن تعديلها.`
                    : `Apply ${label(providerEventResolution)} to exact provider event ${providerEventSelection.eventId}${providerEventSelection.conflictId ? ` and conflict ${providerEventSelection.conflictId}` : ""}? This appends immutable audited evidence.`,
                  confirmLabel: isAr ? "تطبيق" : "Apply",
                  destructive: true,
                }))
              ) {
                return;
              }
              setActionError(null);
              setActionMessage(null);
              if (providerEventResolution === "carrier_state_reconciled") {
                if (!providerEventSelection.practiceId) return;
                reconcileProviderA2p.mutate({
                  practiceId: providerEventSelection.practiceId,
                  remediation: {
                    providerEventId: providerEventSelection.eventId,
                    conflictId: providerEventSelection.conflictId ?? undefined,
                    operationId: providerEventOperationId,
                  },
                });
                return;
              }
              if (
                providerEventResolution === "provider_attested_no_projection"
              ) {
                if (!providerSupportReason) return;
                resolveProviderEvent.mutate({
                  eventId: providerEventSelection.eventId,
                  conflictId: providerEventSelection.conflictId,
                  operationId: providerEventOperationId,
                  resolution: providerEventResolution,
                  externalEvidenceReference: providerSupportReference.trim(),
                  reasonCode: providerSupportReason,
                  providerAttestationConfirmed: true,
                });
                return;
              }
              resolveProviderEvent.mutate({
                eventId: providerEventSelection.eventId,
                conflictId: providerEventSelection.conflictId,
                operationId: providerEventOperationId,
                resolution: providerEventResolution,
              });
            }}
          >
            <ShieldCheck className="me-2 h-4 w-4" />
            {isAr ? "تطبيق المعالجة المدققة" : "Apply audited resolution"}
          </Button>
        </div>
      ) : null}

      <div className="mt-5">
        <h3 className="text-sm font-semibold">
          {isAr
            ? "سجل معالجة أحداث المزوّد"
            : "Provider-event resolution history"}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {isAr
            ? `أحدث ${QUEUE_LIMIT} سجل معالجة غير قابل للتعديل. يحتوي هذا العرض على معرّفات UUID التشغيلية وتصنيفات المعالجة فقط؛ وتُستبعد حقول الرسالة والمُرسل وتفاصيل المزوّد والمعلومات الصحية المحمية من جهة الخادم.`
            : `Newest ${QUEUE_LIMIT} immutable resolution records. This view contains operational UUIDs and resolution classifications only; message, sender, provider detail, and PHI fields are excluded server-side.`}
        </p>
        {providerEventResolutionHistory.error ? (
          <QueueError>
            {isAr
              ? "تعذّر تحميل سجل معالجة أحداث المزوّد."
              : "Could not load provider-event resolution history."}
          </QueueError>
        ) : providerEventResolutionHistory.data ? (
          <>
            <div className="mt-3 overflow-x-auto rounded-md border border-border">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                    <th className="px-3 py-2 font-medium">{isAr ? "وقت المعالجة" : "Resolved"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "الحادثة" : "Incident"}</th>
                    <th className="px-3 py-2 font-medium">
                      {isAr ? "المعالجة / الأدلة" : "Resolution / evidence"}
                    </th>
                    <th className="px-3 py-2 font-medium">{isAr ? "المشغّل" : "Operator"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {providerEventResolutionHistory.data.events.map((item) => (
                    <tr key={item.resolutionId}>
                      <td className="px-3 py-2 align-top">
                        {formatTimestamp(item.resolvedAt, locale)}
                      </td>
                      <td className="px-3 py-2 align-top">
                        <p className="break-all font-mono">
                          {isAr ? "الحدث" : "event"} {item.eventId}
                        </p>
                        <p className="mt-1 break-all font-mono text-muted-foreground">
                          {isAr ? "التعارض" : "conflict"} {item.conflictId ?? "—"}
                        </p>
                      </td>
                      <td className="px-3 py-2 align-top capitalize">
                        {label(item.kind, isAr)} · {label(item.resolution, isAr)}
                        <p className="mt-1 text-muted-foreground">
                          {label(item.reasonCode)} · {label(item.evidenceType)}
                        </p>
                        {item.externalEvidenceReference ? (
                          <p className="mt-1 break-all font-mono text-muted-foreground">
                            {isAr ? "المرجع" : "reference"}{" "}
                            {safeProviderEvidenceId(
                              item.externalEvidenceReference,
                            )}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 align-top">
                        {item.operatorLabel}
                      </td>
                    </tr>
                  ))}
                  {providerEventResolutionHistory.data.events.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-3 py-5 text-center text-muted-foreground"
                      >
                        {isAr
                          ? "لا توجد معالجات مسجّلة لأحداث المزوّد."
                          : "No provider-event resolutions are recorded."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            {providerEventResolutionHistory.data.truncated ? (
              <p className="mt-2 text-xs font-medium text-amber-700">
                {isAr
                  ? `سجل المعالجة محدود بأحدث ${QUEUE_LIMIT} صفًا.`
                  : `Resolution history is bounded to the newest ${QUEUE_LIMIT} rows.`}
              </p>
            ) : null}
          </>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {isAr
              ? "جارٍ تحميل سجل معالجة أحداث المزوّد…"
              : "Loading provider-event resolution history…"}
          </p>
        )}
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <div>
          <h3 className="text-sm font-semibold">
            {isAr ? "استثناءات محاولات الإرسال" : "Send-attempt exceptions"}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr
              ? `${QUEUE_LIMIT} صفًا كحد أقصى. مطالبات الاتصال اليتيمة ظاهرة للتحقيق لكن لا يوجد لها اختصار إصلاح غير آمن.`
              : `At most ${QUEUE_LIMIT} rows. Orphan communication claims are visible for investigation but have no unsafe repair shortcut.`}
          </p>
          {attemptQueue.error ? (
            <QueueError>
              {isAr
                ? "تعذّر تحميل قائمة استرداد محاولات الإرسال."
                : "Could not load the send-attempt recovery queue."}
            </QueueError>
          ) : attemptQueue.data ? (
            <div className="mt-3 overflow-x-auto rounded-md border border-border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                    <th className="px-3 py-2 font-medium">{isAr ? "العمر / المزوّد" : "Age / provider"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "الأدلة" : "Evidence"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "الإجراء" : "Action"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {attemptQueue.data.items.map((item) => (
                    <tr
                      key={`${item.practiceId}:${item.attemptId ?? item.communicationId}`}
                    >
                      <td className="px-3 py-2 align-top">
                        <p>{formatTimestamp(item.createdAt, locale)}</p>
                        <p className="text-xs capitalize text-muted-foreground">
                          {item.provider ?? (isAr ? "لا توجد محاولة" : "No attempt")} ·{" "}
                          {label(item.classification, isAr)}
                        </p>
                      </td>
                      <td className="px-3 py-2 align-top">
                        <p className="break-all font-mono text-xs">
                          {isAr ? "العيادة" : "practice"} {item.practiceId}
                        </p>
                        <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                          {item.attemptId
                            ? `${isAr ? "المحاولة" : "attempt"} ${item.attemptId}`
                            : `${isAr ? "الاتصال" : "communication"} ${item.communicationId ?? (isAr ? "غير متاح" : "unavailable")}`}
                        </p>
                      </td>
                      <td className="px-3 py-2 align-top">
                        {item.attemptId ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              selectAttempt({
                                practiceId: item.practiceId,
                                attemptId: item.attemptId!,
                                classification:
                                  item.classification as AttemptSelection["classification"],
                              })
                            }
                          >
                            {isAr ? "فحص السجل" : "Inspect history"}
                            <ChevronRight className="ms-1 h-4 w-4 rtl:rotate-180" />
                          </Button>
                        ) : (
                          <span className="text-xs font-medium text-amber-700">
                            {isAr ? "تحقيق يدوي فقط" : "Manual investigation only"}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {attemptQueue.data.items.length === 0 ? (
                    <tr>
                      <td
                        colSpan={3}
                        className="px-3 py-6 text-center text-muted-foreground"
                      >
                        {isAr
                          ? "لا توجد محاولات إرسال متقادمة تحتاج إلى استرداد."
                          : "No stale send attempts need recovery."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              {isAr ? "جارٍ تحميل أدلة الإرسال…" : "Loading send evidence…"}
            </p>
          )}
        </div>

        <div>
          <h3 className="text-sm font-semibold">
            {isAr ? "استثناءات أحداث التسليم" : "Delivery-event exceptions"}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr
              ? `${QUEUE_LIMIT} حدثًا قابلاً للإجراء كحد أقصى. تبقى عمليات الإرسال المقبولة المتقادمة دون استدعاء نهائي للمراقبة فقط.`
              : `At most ${QUEUE_LIMIT} actionable events. Stale accepted sends without a final callback remain monitor-only.`}
          </p>
          {deliveryQueue.error ? (
            <QueueError>
              {isAr
                ? "تعذّر تحميل قائمة استرداد أحداث التسليم."
                : "Could not load the delivery-event recovery queue."}
            </QueueError>
          ) : deliveryQueue.data ? (
            <div className="mt-3 overflow-x-auto rounded-md border border-border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                    <th className="px-3 py-2 font-medium">
                      {isAr ? "الاستلام / المزوّد" : "Received / provider"}
                    </th>
                    <th className="px-3 py-2 font-medium">{isAr ? "الأدلة" : "Evidence"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "الإجراء" : "Action"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {deliveryQueue.data.items.map((item) => (
                    <tr key={item.eventId}>
                      <td className="px-3 py-2 align-top">
                        <p>{formatTimestamp(item.receivedAt, locale)}</p>
                        <p className="text-xs capitalize text-muted-foreground">
                          {item.provider} · {label(item.queueReason, isAr)}
                        </p>
                      </td>
                      <td className="px-3 py-2 align-top">
                        <p className="break-all font-mono text-xs">
                          {isAr ? "الحدث" : "event"} {item.eventId}
                        </p>
                        <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                          {isAr ? "الحادثة" : "incident"}{" "}
                          {item.pendingHistoryId ??
                            (isAr ? "حالة/إسقاط مشتق" : "derived status/projection")}
                        </p>
                      </td>
                      <td className="px-3 py-2 align-top">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            selectDelivery({
                              eventId: item.eventId!,
                              queueReason:
                                item.queueReason as DeliverySelection["queueReason"],
                              pendingHistoryId: item.pendingHistoryId,
                            })
                          }
                        >
                          {isAr ? "فحص السجل" : "Inspect history"}
                          <ChevronRight className="ms-1 h-4 w-4 rtl:rotate-180" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {deliveryQueue.data.items.length === 0 ? (
                    <tr>
                      <td
                        colSpan={3}
                        className="px-3 py-6 text-center text-muted-foreground"
                      >
                        {isAr
                          ? "لا توجد أحداث تسليم تحتاج إلى تسوية."
                          : "No delivery events need reconciliation."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              {isAr ? "جارٍ تحميل أدلة التسليم…" : "Loading delivery evidence…"}
            </p>
          )}
          {deliveryQueue.data?.staleAcceptedWithoutFinalDelivery.length ? (
            <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {isAr
                ? `${deliveryQueue.data.staleAcceptedWithoutFinalDelivery.length} عملية إرسال مقبولة بلا استدعاء نهائي. راقب أدلة التسليم لدى المزوّد؛ لا تتيح هذه الشاشة عن قصد إعادة الإرسال أو تجاوز الحالة.`
                : `${deliveryQueue.data.staleAcceptedWithoutFinalDelivery.length} accepted send(s) have no final callback. Monitor provider delivery evidence; this console intentionally offers no resend or status override.`}
            </div>
          ) : null}
        </div>
      </div>

      {attemptSelection ? (
        <div className="mt-6 rounded-md border border-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold">
                {isAr ? "سجل محاولة الإرسال المحددة" : "Exact send-attempt history"}
              </h3>
              <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                {attemptSelection.practiceId}:{attemptSelection.attemptId}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setAttemptSelection(null)}
            >
              {isAr ? "إغلاق" : "Close"}
            </Button>
          </div>
          {attemptDetail.error ? (
            <QueueError>
              {isAr
                ? "تعذّر تحميل سجل محاولة الإرسال هذه."
                : "Could not load this exact send-attempt history."}
            </QueueError>
          ) : attemptDetail.data ? (
            <>
              <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <EvidenceId
                  label={isAr ? "المحاولة" : "Attempt"}
                  value={attemptDetail.data.attempt.id}
                />
                <EvidenceId
                  label={isAr ? "العيادة" : "Practice"}
                  value={attemptDetail.data.attempt.practiceId}
                />
                <EvidenceId
                  label={isAr ? "الفرع" : "Location"}
                  value={attemptDetail.data.attempt.locationId}
                />
                <EvidenceId
                  label={isAr ? "الاتصال" : "Communication"}
                  value={attemptDetail.data.attempt.communicationId}
                />
              </dl>
              <p className="mt-3 text-xs text-muted-foreground">
                {isAr
                  ? `أُنشئت ${formatTimestamp(attemptDetail.data.attempt.createdAt, locale)} · المزوّد ${attemptDetail.data.attempt.provider} · المصدر ${label(attemptDetail.data.attempt.source, true)}`
                  : `Created ${formatTimestamp(attemptDetail.data.attempt.createdAt, locale)} · provider ${attemptDetail.data.attempt.provider} · source ${label(attemptDetail.data.attempt.source)}`}
              </p>
              <div className="mt-4 overflow-x-auto rounded-md border border-border">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                      <th className="px-3 py-2 font-medium">{isAr ? "وقت التسجيل" : "Recorded"}</th>
                      <th className="px-3 py-2 font-medium">{isAr ? "النوع / النتيجة" : "Kind / outcome"}</th>
                      <th className="px-3 py-2 font-medium">
                      {isAr ? "معرّفات الأدلة غير القابلة للتعديل" : "Immutable evidence IDs"}
                    </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {attemptDetail.data.events.map((event) => (
                      <tr key={event.id}>
                        <td className="px-3 py-2 align-top">
                          {formatTimestamp(event.createdAt, locale)}
                        </td>
                        <td className="px-3 py-2 align-top capitalize">
                          {label(event.kind, isAr)} · {label(event.outcome, isAr)}
                        </td>
                        <td className="px-3 py-2 align-top">
                          <p className="break-all font-mono">
                            {isAr ? "الحدث" : "event"} {event.id}
                          </p>
                          <p className="mt-1 break-all font-mono text-muted-foreground">
                            {isAr ? "رسالة المزوّد" : "provider message"}{" "}
                            {safeProviderEvidenceId(event.providerMessageId)}
                          </p>
                          <p className="mt-1 break-all font-mono text-muted-foreground">
                            {isAr ? "المفتاح" : "key"} {event.eventKey}
                          </p>
                        </td>
                      </tr>
                    ))}
                    {attemptDetail.data.events.length === 0 ? (
                      <tr>
                        <td
                          colSpan={3}
                          className="px-3 py-5 text-center text-muted-foreground"
                        >
                          {isAr
                            ? "لم تُسجَّل أي أدلة لنتيجة المزوّد."
                            : "No provider-result evidence has been recorded."}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {isAr
                  ? "تُحذف تفاصيل الحدث النصية وهوية المشغّل عند حدود الخادم لأنها قد تحتوي على بيانات حساسة."
                  : "Free-text event detail and operator identity are omitted at the server boundary because they can contain sensitive data."}
              </p>

              {!effectiveAttemptEvent ||
              effectiveAttemptEvent.outcome === "outcome_unknown" ||
              terminalProjectionOutcome ? (
                <div className="mt-5 rounded-md border border-amber-300 bg-amber-50 p-4">
                  <h4 className="text-sm font-semibold text-amber-950">
                    {isAr
                      ? "تسوية نتيجة المزوّد المراجَعة"
                      : "Reconcile reviewed provider outcome"}
                  </h4>
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <label className="text-xs font-medium">
                      {isAr ? "النتيجة المراجَعة" : "Reviewed outcome"}
                      {terminalProjectionOutcome ? (
                        <Input
                          className="mt-1 capitalize"
                          value={label(terminalProjectionOutcome, isAr)}
                          readOnly
                        />
                      ) : (
                        <select
                          className={`${selectClassName} mt-1`}
                          value={attemptOutcome}
                          onChange={(event) => {
                            setAttemptOutcome(
                              event.target.value as AttemptOutcome | "",
                            );
                            if (event.target.value !== "accepted")
                              setProviderMessageId("");
                            setAttemptReviewed(false);
                          }}
                        >
                          <option value="">
                            {isAr ? "اختر النتيجة المراجَعة" : "Choose reviewed outcome"}
                          </option>
                          <option value="accepted">
                            {isAr ? "قبِلها المزوّد" : "Accepted by provider"}
                          </option>
                          <option value="definite_failure">
                            {isAr ? "إخفاق مؤكد" : "Definite failure"}
                          </option>
                        </select>
                      )}
                    </label>
                    <label className="text-xs font-medium">
                      {isAr ? "مصدر الأدلة" : "Evidence source"}
                      <select
                        className={`${selectClassName} mt-1`}
                        value={attemptEvidence}
                        onChange={(event) => {
                          setAttemptEvidence(event.target.value);
                          setAttemptReviewed(false);
                        }}
                      >
                        <option value="">
                          {isAr ? "اختر الأدلة المراجَعة" : "Choose evidence reviewed"}
                        </option>
                        <option value="provider_portal_status">
                          {isAr ? "الحالة في بوابة المزوّد" : "Provider portal status"}
                        </option>
                        <option value="provider_support_confirmation">
                          {isAr
                            ? "تأكيد من دعم المزوّد"
                            : "Provider support confirmation"}
                        </option>
                        <option value="durable_provider_audit">
                          {isAr
                            ? "سجل تدقيق دائم لدى المزوّد"
                            : "Durable provider audit record"}
                        </option>
                      </select>
                    </label>
                  </div>
                  {reviewedAttemptOutcome === "accepted" &&
                  !terminalProjectionOutcome ? (
                    <label className="mt-3 block text-xs font-medium">
                      {isAr ? "معرّف رسالة المزوّد الدقيق" : "Exact provider message ID"}
                      <Input
                        className="mt-1 font-mono"
                        value={providerMessageId}
                        maxLength={255}
                        autoComplete="off"
                        aria-invalid={providerIdLooksSensitive}
                        placeholder={
                          isAr ? "معرّف أدلة المزوّد فقط" : "Provider evidence ID only"
                        }
                        onChange={(event) => {
                          setProviderMessageId(event.target.value);
                          setAttemptReviewed(false);
                        }}
                      />
                    </label>
                  ) : null}
                  {providerIdLooksSensitive ? (
                    <p className="mt-2 text-xs font-medium text-destructive">
                      {isAr
                        ? "هذه القيمة تشبه رقم هاتف أو حجبها الخادم. لا يمكن استخدامها كدليل استرداد."
                        : "This value is phone-like or was withheld by the server. It cannot be used as recovery evidence."}
                    </p>
                  ) : null}
                  <label className="mt-3 flex items-start gap-2 text-xs text-amber-950">
                    <Checkbox
                      checked={attemptReviewed}
                      onChange={(event) =>
                        setAttemptReviewed(event.target.checked)
                      }
                    />
                    <span>
                      {isAr
                        ? "راجعت هذه المحاولة تحديدًا وسجل أحداثها غير القابل للتعديل، وتأكدت من النتيجة المختارة مقابل مصدر الأدلة، ولم أنسخ رقم هاتف أو نص رسالة أو اسم عميل أو معلومات صحية محمية."
                        : "I reviewed this exact attempt and its immutable event history, confirmed the selected outcome against the evidence source, and did not copy a phone number, message body, client name, or PHI."}
                    </span>
                  </label>
                  <p className="mt-3 break-all font-mono text-[11px] text-amber-900">
                    {isAr ? "معرّف UUID للتسوية: " : "Reconciliation UUID: "}
                    {attemptReconciliationId}
                  </p>
                  <Button
                    type="button"
                    className="mt-3"
                    disabled={!canReconcileAttempt}
                    onClick={async () => {
                      if (
                        !attemptSelection ||
                        !attemptReconciliationId ||
                        !reviewedAttemptOutcome ||
                        !attemptEvidence
                      ) {
                        return;
                      }
                      const acceptedProviderId =
                        reviewedAttemptOutcome === "accepted"
                          ? reviewedProviderMessageId
                          : undefined;
                      if (
                        !(await confirm({
                          title: isAr
                            ? "تسجيل النتيجة المراجَعة؟"
                            : "Record reviewed outcome?",
                          description: isAr
                            ? `سيتم تسجيل ${label(reviewedAttemptOutcome, true)} للمحاولة ${attemptSelection.attemptId}. تُكتب أدلة تسوية لا يمكن تعديلها.`
                            : `Record ${label(reviewedAttemptOutcome)} for exact attempt ${attemptSelection.attemptId}? This writes immutable reconciliation evidence.`,
                          confirmLabel: isAr ? "تسجيل" : "Record",
                          destructive: true,
                        }))
                      ) {
                        return;
                      }
                      setActionError(null);
                      setActionMessage(null);
                      reconcileAttempt.mutate({
                        practiceId: attemptSelection.practiceId,
                        attemptId: attemptSelection.attemptId,
                        reconciliationId: attemptReconciliationId,
                        outcome: reviewedAttemptOutcome,
                        providerMessageId: acceptedProviderId,
                        detail: `Evidence source ${attemptEvidence}; reviewed outcome ${reviewedAttemptOutcome}; exact immutable attempt history reviewed; sensitive content excluded.`,
                      });
                    }}
                  >
                    <CheckCircle2 className="me-2 h-4 w-4" />
                    {isAr ? "تسجيل النتيجة المراجَعة" : "Record reviewed outcome"}
                  </Button>
                </div>
              ) : (
                <div className="mt-5 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">
                  {isAr
                    ? "النتيجة النهائية المؤكدة من الخادم: "
                    : "Backend-confirmed terminal outcome: "}
                  {label(effectiveAttemptEvent.outcome, isAr)}.
                </div>
              )}

              {backendConfirmedFailure ? (
                <div className="mt-4 rounded-md border border-destructive/30 bg-destructive/5 p-4">
                  <h4 className="text-sm font-semibold">
                    {isAr
                      ? "إعادة إرسال صريحة بعد إخفاق مؤكد"
                      : "Explicit resend after definite failure"}
                  </h4>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {isAr
                      ? "يؤكد سجل الخادم وجود إخفاق مؤكد. سيعيد الخادم مع ذلك التحقق من الاتصال الفاشل ونافذة المزوّد وهوية العيادة وأي إعادة إرسال سابقة قبل الإرسال."
                      : "The backend ledger confirms a definite failure. The backend will still re-check the failed communication, provider window, clinic identity, and prior resend before sending."}
                  </p>
                  <label className="mt-3 flex items-start gap-2 text-xs">
                    <Checkbox
                      checked={resendReviewed}
                      disabled={resendCompleted}
                      onChange={(event) =>
                        setResendReviewed(event.target.checked)
                      }
                    />
                    <span>
                      {isAr
                        ? "أؤكد أن هذه هي المحاولة الفاشلة المحددة وأفوّض بإرسال جديد واحد عبر المزوّد. أفهم أن التواصل المكرر ممكن إذا رُوجعت الأدلة الخارجية بشكل خاطئ."
                        : "I confirm this is the exact failed attempt and authorize one new provider send. I understand duplicate outreach is possible if external evidence was reviewed incorrectly."}
                    </span>
                  </label>
                  <p className="mt-3 break-all font-mono text-[11px] text-muted-foreground">
                    {isAr ? "معرّف UUID لإعادة الإرسال: " : "Resend UUID: "}
                    {resendId}
                  </p>
                  <Button
                    type="button"
                    variant="destructive"
                    className="mt-3"
                    disabled={
                      !resendReviewed ||
                      !resendId ||
                      resendCompleted ||
                      resendAttempt.isPending
                    }
                    onClick={async () => {
                      if (!resendId) return;
                      if (
                        !(await confirm({
                          title: isAr
                            ? "إرسال رسالة نصية جديدة؟"
                            : "Send one new SMS?",
                          description: isAr
                            ? `سيتم إرسال رسالة نصية جديدة واحدة بدل المحاولة الفاشلة ${attemptSelection.attemptId}. هذا إجراء خارجي لا يمكن التراجع عنه.`
                            : `Send one new SMS for definitively failed attempt ${attemptSelection.attemptId}? This is an external side effect.`,
                          confirmLabel: isAr ? "إرسال" : "Send",
                          destructive: true,
                        }))
                      ) {
                        return;
                      }
                      setActionError(null);
                      setActionMessage(null);
                      resendAttempt.mutate({
                        practiceId: attemptSelection.practiceId,
                        attemptId: attemptSelection.attemptId,
                        resendId,
                      });
                    }}
                  >
                    <RotateCcw className="me-2 h-4 w-4" />
                    {resendCompleted
                      ? isAr
                        ? "طُلبت إعادة الإرسال مسبقًا"
                        : "Resend already requested"
                      : isAr
                        ? "تأكيد إعادة إرسال واحدة"
                        : "Confirm one resend"}
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              {isAr ? "جارٍ تحميل سجل المحاولة…" : "Loading exact attempt history…"}
            </p>
          )}
        </div>
      ) : null}

      {deliverySelection ? (
        <div className="mt-6 rounded-md border border-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold">
                {isAr ? "سجل حدث التسليم المحدد" : "Exact delivery-event history"}
              </h3>
              <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                {deliverySelection.eventId}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setDeliverySelection(null)}
            >
              {isAr ? "إغلاق" : "Close"}
            </Button>
          </div>
          {deliveryDetail.error ? (
            <QueueError>
              {isAr
                ? "تعذّر تحميل سجل حدث التسليم هذا."
                : "Could not load this exact delivery-event history."}
            </QueueError>
          ) : deliveryDetail.data ? (
            <>
              <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <EvidenceId
                  label={isAr ? "الحدث" : "Event"}
                  value={deliveryDetail.data.event.id}
                />
                <EvidenceId
                  label={isAr ? "حدث المزوّد" : "Provider event"}
                  value={deliveryDetail.data.event.providerEventId}
                />
                <EvidenceId
                  label={isAr ? "رسالة المزوّد" : "Provider message"}
                  value={safeProviderEvidenceId(
                    deliveryDetail.data.event.providerMessageId,
                  )}
                />
                <EvidenceId
                  label={isAr ? "بصمة الحمولة" : "Payload fingerprint"}
                  value={deliveryDetail.data.event.payloadFingerprintSha256}
                />
              </dl>
              <p className="mt-3 text-xs text-muted-foreground">
                {isAr
                  ? `استُلم ${formatTimestamp(deliveryDetail.data.event.receivedAt, locale)} · المزوّد ${deliveryDetail.data.event.provider} · الحدث ${label(deliveryDetail.data.event.providerEventType)} · الحالة المرصودة ${label(deliveryDetail.data.event.providerStatus)} · التصنيف ${label(deliveryDetail.data.event.classification, true)} · رمز الخطأ ${deliveryDetail.data.event.providerErrorCode ?? "—"}`
                  : `Received ${formatTimestamp(deliveryDetail.data.event.receivedAt, locale)} · provider ${deliveryDetail.data.event.provider} · event ${label(deliveryDetail.data.event.providerEventType)} · observed ${label(deliveryDetail.data.event.providerStatus)} · classified ${label(deliveryDetail.data.event.classification)} · error code ${deliveryDetail.data.event.providerErrorCode ?? "—"}`}
              </p>
              <div className="mt-4 overflow-x-auto rounded-md border border-border">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                      <th className="px-3 py-2 font-medium">{isAr ? "وقت التسجيل" : "Recorded"}</th>
                      <th className="px-3 py-2 font-medium">{isAr ? "النوع / النتيجة" : "Kind / result"}</th>
                      <th className="px-3 py-2 font-medium">
                      {isAr ? "روابط الأدلة الدقيقة" : "Exact evidence links"}
                    </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {deliveryDetail.data.history.map((history) => (
                      <tr key={history.id}>
                        <td className="px-3 py-2 align-top">
                          {formatTimestamp(history.createdAt, locale)}
                        </td>
                        <td className="px-3 py-2 align-top capitalize">
                          {label(history.kind, isAr)} · {label(history.result, isAr)} ·{" "}
                          {label(history.classification, isAr)}
                        </td>
                        <td className="px-3 py-2 align-top">
                          <p className="break-all font-mono">
                            {isAr ? "السجل" : "history"} {history.id}
                          </p>
                          <p className="mt-1 break-all font-mono text-muted-foreground">
                            {isAr ? "المراجَع" : "reviewed"} {history.reviewedHistoryId ?? "—"}
                          </p>
                          <p className="mt-1 break-all font-mono text-muted-foreground">
                            {isAr
                              ? `العيادة ${history.practiceId ?? "—"} · المحاولة ${history.attemptId ?? "—"}`
                              : `practice ${history.practiceId ?? "—"} · attempt ${history.attemptId ?? "—"}`}
                          </p>
                          <p className="mt-1 break-all font-mono text-muted-foreground">
                            {isAr ? "المفتاح" : "key"} {history.eventKey}
                          </p>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {isAr
                  ? "تُحذف تفاصيل السجل النصية وهوية المشغّل عند حدود الخادم. يُعرض الإسناد المرشّح فقط كأزواج من معرّفات UUID للعيادة والمحاولة."
                  : "Free-text history detail and operator identity are omitted at the server boundary. Candidate attribution is shown only as tenant and attempt UUID pairs."}
              </p>
              {deliveryDetail.data.truncated ? (
                <p className="mt-2 text-xs font-medium text-destructive">
                  {isAr
                    ? "لهذا الحدث سجل أطول مما يمكن للعرض المحدود إظهاره. لا تقم بتسويته من هذه الشاشة."
                    : "This event has more history than the bounded view can show. Do not reconcile it from this console."}
                </p>
              ) : null}
              {deliveryDetail.data.candidateAttempts.length ? (
                <div className="mt-3 rounded-md border border-border p-3">
                  <p className="text-xs font-semibold">
                    {isAr ? "مرشّحو الإسناد الدقيق" : "Exact attribution candidates"}
                  </p>
                  <ul className="mt-2 space-y-1 font-mono text-xs">
                    {deliveryDetail.data.candidateAttempts.map((candidate) => (
                      <li
                        key={`${candidate.practiceId}:${candidate.attemptId}`}
                        className="break-all"
                      >
                        {candidate.practiceId}:{candidate.attemptId}
                      </li>
                    ))}
                  </ul>
                  {deliveryDetail.data.candidateAttemptsTruncated ? (
                    <p className="mt-2 text-xs font-medium text-amber-700">
                      {isAr
                        ? "أدلة المرشّحين مقتطعة؛ لا تقم بالتسوية من هذا العرض."
                        : "Candidate evidence is truncated; do not reconcile from this view."}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-5 rounded-md border border-amber-300 bg-amber-50 p-4">
                <h4 className="text-sm font-semibold text-amber-950">
                  {isAr
                    ? "تسوية أدلة التسليم المراجَعة"
                    : "Reconcile reviewed delivery evidence"}
                </h4>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <label className="text-xs font-medium">
                    {isAr ? "السبب" : "Reason"}
                    <select
                      className={`${selectClassName} mt-1`}
                      value={deliveryReason}
                      onChange={(event) => {
                        const next = event.target.value as DeliveryReason | "";
                        setDeliveryReason(next);
                        if (next !== "provider_portal_status_review") {
                          setDeliveryClassification("");
                        }
                        setDeliveryReviewed(false);
                      }}
                    >
                      <option value="">
                        {isAr ? "اختر سبب الاسترداد الدقيق" : "Choose exact recovery reason"}
                      </option>
                      {deliveryReasonOptions.map((reason) => (
                        <option key={reason.value} value={reason.value}>
                          {reason.text}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-medium">
                    {isAr ? "التصنيف المراجَع" : "Reviewed classification"}
                    <select
                      className={`${selectClassName} mt-1`}
                      value={deliveryClassification}
                      disabled={
                        deliveryReason !== "provider_portal_status_review"
                      }
                      onChange={(event) => {
                        setDeliveryClassification(
                          event.target.value as DeliveryClassification | "",
                        );
                        setDeliveryReviewed(false);
                      }}
                    >
                      <option value="">
                        {deliveryReason === "provider_portal_status_review"
                          ? isAr
                            ? "اختر الحالة المؤكدة من المزوّد"
                            : "Choose provider-confirmed status"
                          : isAr
                            ? "مشتقة من أدلة دائمة"
                            : "Derived from durable evidence"}
                      </option>
                      <option value="sent">{isAr ? "مُرسل" : "Sent"}</option>
                      <option value="failed">{isAr ? "فشل" : "Failed"}</option>
                      <option value="delivered">
                        {isAr ? "تم التسليم" : "Delivered"}
                      </option>
                    </select>
                  </label>
                </div>
                {quarantineReason ? (
                  <p className="mt-3 break-all font-mono text-[11px] text-amber-900">
                    {isAr ? "الحادثة المراجَعة المحددة:" : "Exact reviewed incident:"}{" "}
                    {deliverySelection.pendingHistoryId ?? (isAr ? "مفقودة" : "missing")}
                  </p>
                ) : null}
                {!exactQuarantineEvidence ? (
                  <p className="mt-2 text-xs font-medium text-destructive">
                    {isAr
                      ? "صف السجل غير المحسوم المحدد غير موجود أو لم يعد مطابقًا لهذه الحادثة. حدّث قبل اتخاذ أي إجراء."
                      : "The exact unresolved history row is absent or no longer matches this incident. Refresh before acting."}
                  </p>
                ) : null}
                <label className="mt-3 flex items-start gap-2 text-xs text-amber-950">
                  <Checkbox
                    checked={deliveryReviewed}
                    onChange={(event) =>
                      setDeliveryReviewed(event.target.checked)
                    }
                  />
                  <span>
                    {isAr
                      ? "راجعت هذا الحدث تحديدًا، والسجل الكامل الظاهر غير القابل للتعديل، وأدلة الاسترداد المختارة. لم أنسخ رقم هاتف أو نص رسالة أو اسم عميل أو معلومات صحية محمية."
                      : "I reviewed this exact event, the complete visible immutable history, and the selected recovery evidence. I did not copy a phone number, message body, client name, or PHI."}
                  </span>
                </label>
                <p className="mt-3 break-all font-mono text-[11px] text-amber-900">
                  {isAr ? "معرّف UUID للتسوية: " : "Reconciliation UUID: "}
                  {deliveryReconciliationId}
                </p>
                <Button
                  type="button"
                  className="mt-3"
                  disabled={
                    !canReconcileDelivery ||
                    deliveryDetail.data.candidateAttemptsTruncated
                  }
                  onClick={async () => {
                    if (
                      !deliveryReason ||
                      !deliveryReconciliationId ||
                      !deliverySelection
                    ) {
                      return;
                    }
                    if (
                      !(await confirm({
                        title: isAr
                          ? "تطبيق إجراء التسليم؟"
                          : "Apply delivery action?",
                        description: isAr
                          ? `سيتم تطبيق ${label(deliveryReason, true)} على حدث التسليم ${deliverySelection.eventId}. تُضاف أدلة مشغّل لا يمكن تعديلها.`
                          : `Apply ${label(deliveryReason)} to exact delivery event ${deliverySelection.eventId}? This appends immutable operator evidence.`,
                        confirmLabel: isAr ? "تطبيق" : "Apply",
                        destructive: true,
                      }))
                    ) {
                      return;
                    }
                    setActionError(null);
                    setActionMessage(null);
                    reconcileDelivery.mutate({
                      deliveryEventId: deliverySelection.eventId,
                      reconciliationId: deliveryReconciliationId,
                      reviewedHistoryId: quarantineReason
                        ? (deliverySelection.pendingHistoryId ?? undefined)
                        : undefined,
                      classification:
                        deliveryReason === "provider_portal_status_review"
                          ? deliveryClassification || undefined
                          : undefined,
                      reasonCode: deliveryReason,
                    });
                  }}
                >
                  <CheckCircle2 className="me-2 h-4 w-4" />
                  {isAr
                    ? "تسجيل إجراء التسليم المراجَع"
                    : "Record reviewed delivery action"}
                </Button>
              </div>
            </>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              {isAr ? "جارٍ تحميل سجل التسليم…" : "Loading exact delivery history…"}
            </p>
          )}
        </div>
      ) : null}

      {attemptQueue.data?.items.length === QUEUE_LIMIT ||
      deliveryQueue.data?.items.length === QUEUE_LIMIT ? (
        <div className="mt-4 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {isAr
            ? "بلغت إحدى القوائم حد العرض. عالج أقدم الأدلة أو ضيّق نطاقها، ثم حدّث قبل الاستنتاج بأن القائمة خالية."
            : "A queue reached its display bound. Resolve or narrow the oldest evidence, then refresh before concluding the queue is clear."}
        </div>
      ) : null}
    </section>
  );
}

"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  ExternalLink,
  FlaskConical,
  History,
  Loader2,
  UserRoundCheck,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  dateTimeLocalInputUtcInstant,
  formatDateTimeLocalInputForTimeZone,
} from "@/lib/date-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LabNavigation } from "@/components/labs/lab-navigation";
import { intlLocale, useTranslation } from "@/lib/i18n";

type InboxFilter =
  | "action_required"
  | "awaiting_results"
  | "awaiting_review"
  | "critical"
  | "follow_up"
  | "all";

type ActionPanel =
  | { kind: "complete"; id: string; operationId: string }
  | { kind: "follow_up"; id: string; operationId: string }
  | { kind: "complete_follow_up"; id: string; operationId: string }
  | null;

type CompletionForm = {
  resultValue: string;
  unit: string;
  referenceRangeLow: string;
  referenceRangeHigh: string;
  resultFlag: "unknown" | "normal" | "abnormal" | "critical";
};

const FILTERS: Array<{ value: InboxFilter; label: string; labelAr: string }> = [
  { value: "action_required", label: "Action required", labelAr: "بحاجة لإجراء" },
  { value: "awaiting_results", label: "Awaiting values", labelAr: "بانتظار القيم" },
  { value: "awaiting_review", label: "Awaiting review", labelAr: "بانتظار المراجعة" },
  { value: "critical", label: "Critical", labelAr: "حرجة" },
  { value: "follow_up", label: "Follow-up", labelAr: "متابعة" },
  { value: "all", label: "All", labelAr: "الكل" },
];
const INBOX_FILTER_VALUES = new Set<InboxFilter>(
  FILTERS.map((item) => item.value),
);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const FLAG_LABELS: Record<string, { en: string; ar: string }> = {
  unknown: { en: "Not assessed", ar: "غير مقيّمة" },
  normal: { en: "Normal", ar: "طبيعية" },
  abnormal: { en: "Abnormal", ar: "غير طبيعية" },
  critical: { en: "Critical", ar: "حرجة" },
};

const STATUS_LABELS: Record<string, { en: string; ar: string }> = {
  pending: { en: "Pending", ar: "معلّقة" },
  completed: { en: "Completed", ar: "مكتملة" },
  reviewed: { en: "Reviewed", ar: "تمت مراجعتها" },
};

const EVENT_LABELS_AR: Record<string, string> = {
  created: "إنشاء",
  completed: "إكمال",
  reviewed: "مراجعة",
  follow_up_assigned: "إسناد متابعة",
  follow_up_reassigned: "إعادة إسناد متابعة",
  follow_up_completed: "إكمال متابعة",
};

function labelFor(
  map: Record<string, { en: string; ar: string }>,
  key: string,
  isAr: boolean,
): string {
  const entry = map[key];
  if (!entry) return key.replaceAll("_", " ");
  return isAr ? entry.ar : entry.en;
}

const EMPTY_COMPLETION: CompletionForm = {
  resultValue: "",
  unit: "",
  referenceRangeLow: "",
  referenceRangeHigh: "",
  resultFlag: "unknown",
};

function formatEvidenceTime(
  value: Date | string | null | undefined,
  timeZone?: string | null,
  locale?: string,
): string {
  const notRecorded = locale === "ar" ? "غير مسجّل" : "Not recorded";
  if (!value) return notRecorded;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return notRecorded;
  try {
    return date.toLocaleString(intlLocale(locale), {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: timeZone ?? undefined,
    });
  } catch {
    return date.toLocaleString(intlLocale(locale));
  }
}

function canManage(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian" || role === "technician";
}

function canReview(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian";
}

function LabResultsLoading() {
  const { locale } = useTranslation();
  return (
    <div
      className="space-y-4 motion-safe:animate-pulse"
      role="status"
      aria-label={locale === "ar" ? "جارٍ تحميل صندوق نتائج المختبر" : "Loading clinic lab inbox"}
    >
      <div className="h-16 rounded-xl border border-border bg-card/80" />
      <div className="h-12 rounded-lg border border-border bg-card/70" />
      <div className="h-44 rounded-xl border border-border bg-card/70" />
    </div>
  );
}

function LabResultHistory({
  resultId,
  timeZone,
}: {
  resultId: string;
  timeZone?: string | null;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [expanded, setExpanded] = useState(false);
  const history = trpc.records.listLabResultHistory.useQuery(
    { id: resultId },
    { enabled: expanded, staleTime: 60_000 },
  );

  return (
    <div className="border-t border-border pt-3">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <History className="me-1.5 h-4 w-4" aria-hidden="true" />
        {expanded
          ? isAr ? "إخفاء سجل الأدلة" : "Hide evidence history"
          : isAr ? "عرض سجل الأدلة" : "Show evidence history"}
      </Button>
      {expanded ? (
        <div className="mt-3 space-y-2" aria-live="polite">
          {history.isLoading ? (
            <p className="text-sm text-muted-foreground">
              {isAr ? "جارٍ تحميل السجل…" : "Loading evidence…"}
            </p>
          ) : history.error ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              <span>
                {isAr ? "تعذّر تحميل سجل الأدلة." : "Evidence history could not be loaded."}{" "}
                {history.error.message}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={history.isFetching}
                onClick={() => void history.refetch()}
              >
                {isAr ? "إعادة المحاولة" : "Retry"}
              </Button>
            </div>
          ) : history.data?.length ? (
            <ol className="space-y-2">
              {history.data.map((event) => (
                <li key={event.id} className="rounded-md bg-muted/50 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={cn("font-medium", !isAr && "capitalize")}>
                      {isAr && EVENT_LABELS_AR[event.eventType]
                        ? EVENT_LABELS_AR[event.eventType]
                        : event.eventType.replaceAll("_", " ")}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatEvidenceTime(event.createdAt, timeZone, locale)} · {event.actorName}
                    </span>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    {event.resultValue
                      ? `${isAr ? "لقطة:" : "Snapshot:"} ${event.resultValue}${event.unit ? ` ${event.unit}` : ""}${
                          event.referenceRangeLow != null && event.referenceRangeHigh != null
                            ? ` · ${isAr ? "المدى المرجعي" : "reference"} ${event.referenceRangeLow}–${event.referenceRangeHigh}`
                            : ""
                        } · ${labelFor(FLAG_LABELS, event.resultFlag, isAr)}`
                      : isAr
                        ? "القيم معلّقة عند هذا الحدث"
                        : "Values pending at this event"}
                  </p>
                  {event.note ? <p className="mt-1">{event.note}</p> : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">
              {isAr
                ? "لا يتوفر سجل أحداث ثابت لهذه النتيجة القديمة."
                : "No immutable event history is available for this legacy result."}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

function LabResultsInboxContent() {
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const [filter, setFilter] = useState<InboxFilter>("action_required");
  const [actionPanel, setActionPanel] = useState<ActionPanel>(null);
  const [completion, setCompletion] = useState<CompletionForm>(EMPTY_COMPLETION);
  const [followUpAssignee, setFollowUpAssignee] = useState("");
  const [followUpDueAt, setFollowUpDueAt] = useState("");
  const [followUpNote, setFollowUpNote] = useState("");
  const [followUpOutcome, setFollowUpOutcome] = useState("");
  const reviewOperationIds = useRef(new Map<string, string>());

  const reviewOperationId = (resultId: string) => {
    const existing = reviewOperationIds.current.get(resultId);
    if (existing) return existing;
    const created = crypto.randomUUID();
    reviewOperationIds.current.set(resultId, created);
    return created;
  };

  const role = session?.user?.role;
  const isManager = canManage(role);
  const isReviewer = canReview(role);
  const isFrontDesk = role === "front_desk";
  const settings = trpc.records.settings.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  const requestedResultId = searchParams.get("resultId");
  const selectedResultId = requestedResultId && UUID_PATTERN.test(requestedResultId)
    ? requestedResultId
    : undefined;
  const inbox = trpc.records.listLabReviewInbox.useQuery({
    filter,
    limit: 100,
    resultId: selectedResultId,
  });
  const assignees = trpc.records.listLabAssignees.useQuery(undefined, {
    enabled: isManager,
    staleTime: 5 * 60 * 1000,
  });

  useEffect(() => {
    const requestedFilter = searchParams.get("filter") as InboxFilter | null;
    if (requestedFilter && INBOX_FILTER_VALUES.has(requestedFilter)) {
      setFilter(requestedFilter);
    }
  }, [searchParams]);

  const refresh = async (patientId?: string) => {
    await Promise.all([
      utils.records.listLabReviewInbox.invalidate(),
      utils.records.listLabResultHistory.invalidate(),
      patientId
        ? utils.records.listLabResults.invalidate({ patientId })
        : Promise.resolve(),
    ]);
  };

  const completeResult = trpc.records.completeLabResult.useMutation({
    onSuccess: async (result) => {
      toast.success(
        isAr
          ? "اكتملت النتيجة وأُضيفت إلى قائمة المراجعة"
          : "Result completed and added to the review queue",
      );
      setActionPanel(null);
      setCompletion(EMPTY_COMPLETION);
      await refresh(result.patientId);
    },
    onError: (error) => toast.error(error.message),
  });
  const reviewResult = trpc.records.updateLabResultStatus.useMutation({
    onSuccess: async (result) => {
      toast.success(isAr ? "تم تسجيل المراجعة" : "Review evidence recorded");
      reviewOperationIds.current.delete(result.id);
      await refresh(result.patientId);
    },
    onError: (error) => toast.error(error.message),
  });
  const assignFollowUp = trpc.records.assignLabFollowUp.useMutation({
    onSuccess: async (result) => {
      toast.success(isAr ? "تم تسجيل مسؤول المتابعة" : "Follow-up owner recorded");
      setActionPanel(null);
      setFollowUpAssignee("");
      setFollowUpDueAt("");
      setFollowUpNote("");
      await refresh(result.patientId);
    },
    onError: (error) => toast.error(error.message),
  });
  const completeFollowUp = trpc.records.completeLabFollowUp.useMutation({
    onSuccess: async (result) => {
      toast.success(isAr ? "تم تسجيل إكمال المتابعة" : "Follow-up completion recorded");
      setActionPanel(null);
      setFollowUpOutcome("");
      await refresh(result.patientId);
    },
    onError: (error) => toast.error(error.message),
  });

  const rows = inbox.data?.items ?? [];
  const actionCount = useMemo(
    () => isFrontDesk
      ? rows.length
      : rows.filter(
          (row) => row.status !== "reviewed" || row.followUpStatus === "open",
        ).length,
    [isFrontDesk, rows],
  );
  const timeZone = settings.data?.timezone;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="font-heading text-2xl font-semibold">
            {isAr ? "صندوق نتائج المختبر" : "Lab Inbox"}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {isFrontDesk
              ? isAr
                ? "متابعات المختبر المسندة إليك، مع تعليمات الفريق السريري."
                : "Your assigned lab follow-up, with instructions from the clinical team."
              : isAr
                ? "قائمة موحّدة للعيادة للقيم المعلّقة والمراجعة السريرية والمتابعات المسندة."
                : "One clinic-wide queue for pending values, clinical review, and owned follow-up."}
          </p>
        </div>
        <Badge variant={actionCount > 0 ? "destructive" : "secondary"} className="w-fit">
          {isAr
            ? `${actionCount} ${actionCount === 1 ? "عنصر" : "عناصر"} بحاجة لإجراء`
            : `${actionCount} action ${actionCount === 1 ? "item" : "items"} shown`}
        </Badge>
      </div>

      {!isFrontDesk && process.env.NEXT_PUBLIC_LAB_REPORT_INTAKE_ENABLED === "true" ? (
        <LabNavigation active="results" />
      ) : null}
      {selectedResultId ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 p-4 text-sm">
          <span className="font-medium">
            {isAr ? "عرض النتيجة المحددة" : "Showing selected result"}
          </span>
          <Button asChild variant="outline" size="sm">
            <Link href="/lab-results">{isAr ? "العودة إلى القائمة" : "Return to queue"}</Link>
          </Button>
        </div>
      ) : null}

      {!isFrontDesk && !selectedResultId ? (
        <div
          className="flex gap-2 overflow-x-auto pb-1"
          role="group"
          aria-label={isAr ? "تصفية نتائج المختبر" : "Filter lab results"}
        >
          {FILTERS.map((item) => (
            <Button
              key={item.value}
              type="button"
              size="sm"
              variant={filter === item.value ? "default" : "outline"}
              aria-pressed={filter === item.value}
              onClick={() => setFilter(item.value)}
              className="shrink-0"
            >
              {isAr ? item.labelAr : item.label}
            </Button>
          ))}
        </div>
      ) : null}

      {settings.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <span>
            {isAr
              ? "تعذّر تحميل المنطقة الزمنية للعيادة؛ إسناد المتابعات متوقف وقد تظهر الأوقات بتوقيت جهازك."
              : "The clinic timezone could not be loaded; follow-up assignment is paused and times may show in your device's timezone."}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={settings.isFetching}
            onClick={() => void settings.refetch()}
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : null}

      {inbox.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-5 text-sm text-destructive">
          <span>
            {isAr ? "تعذّر تحميل صندوق نتائج المختبر." : "Unable to load the lab inbox."}{" "}
            {inbox.error.message}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={inbox.isFetching}
            onClick={() => void inbox.refetch()}
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : inbox.isLoading ? (
        <LabResultsLoading />
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center">
          <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" aria-hidden="true" />
          <h2 className="mt-3 font-medium">
            {isFrontDesk
              ? isAr ? "لا توجد متابعات مختبر مسندة إليك" : "No assigned lab follow-up"
              : isAr ? "لا توجد نتائج مختبر في هذا العرض" : "No lab results in this view"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {isFrontDesk
              ? isAr ? "قائمتك خالية." : "Your assigned queue is clear."
              : isAr ? "القائمة المحددة خالية." : "The selected queue is clear."}
          </p>
        </div>
      ) : (
        <div className="space-y-4" aria-live="polite">
          {inbox.data?.truncated ? (
            <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
              {isFrontDesk
                ? isAr
                  ? "تُعرض أعلى 100 متابعة أولوية مسندة إليك. أكمل العناصر أو اطلب من الفريق السريري إعادة إسنادها، ثم حدّث الصفحة لعرض البقية."
                  : "Your 100 highest-priority assigned items are shown. Complete or ask the clinical team to reassign items, then refresh to reveal the remainder."
                : isAr
                  ? "أكثر من 100 نتيجة تطابق هذا العرض. ضيّق التصفية حتى لا يُخفى أي عنصر بحاجة لإجراء."
                  : "More than 100 results match this view. Refine the filter so no action item is hidden beyond the current page."}
            </div>
          ) : null}
          {rows.map((row) => {
            const isCritical = row.resultFlag === "critical";
            const isAbnormal = row.resultFlag === "abnormal";
            const panelOpen = actionPanel?.id === row.id;
            const canCompleteAssignedFollowUp =
              row.status !== "pending" &&
              row.followUpStatus === "open" &&
              (isManager ||
                (role === "front_desk" &&
                  row.followUpAssignedTo === session?.user?.id));
            const selectedAssigneeRole = assignees.data?.find(
              (person) => person.id === followUpAssignee,
            )?.role;
            const followUpDueRequired = row.resultFlag === "critical";
            const followUpNoteRequired = selectedAssigneeRole === "front_desk";
            const followUpDueInstant = followUpDueAt
              ? dateTimeLocalInputUtcInstant(followUpDueAt, timeZone)
              : null;
            const followUpDueInvalid = Boolean(followUpDueAt) && !followUpDueInstant;
            return (
              <Card
                key={row.id}
                className={cn(
                  isCritical && "border-red-500/70 bg-red-50/40 dark:bg-red-950/10",
                  !isCritical && isAbnormal && "border-amber-400/70",
                )}
              >
                <CardHeader className="pb-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {isCritical ? <AlertTriangle className="h-4 w-4 text-red-600" aria-label={isAr ? "نتيجة حرجة" : "Critical result"} /> : null}
                        <CardTitle className="text-base">{row.patientName} · {row.testName}</CardTitle>
                        <Badge variant={isCritical ? "destructive" : isAbnormal ? "outline" : "secondary"}>
                          {isFrontDesk
                            ? isAr ? "متابعة مسندة" : "Assigned follow-up"
                            : row.resultFlag === "unknown"
                              ? labelFor(STATUS_LABELS, row.status, isAr)
                              : labelFor(FLAG_LABELS, row.resultFlag, isAr)}
                        </Badge>
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {isFrontDesk ? (
                          isAr
                            ? "القيم السريرية مقيّدة؛ اتبع التعليمات أدناه."
                            : "Clinical values are restricted; follow the instructions below."
                        ) : (
                          <>
                            {row.resultValue ?? (isAr ? "القيم معلّقة" : "Values pending")}{row.unit ? ` ${row.unit}` : ""}
                            {row.referenceRangeLow != null && row.referenceRangeHigh != null
                              ? ` · ${isAr ? "المدى المرجعي" : "Reference"} ${row.referenceRangeLow}–${row.referenceRangeHigh}`
                              : ""}
                          </>
                        )}
                      </p>
                    </div>
                    {!isFrontDesk ? (
                      <Button asChild variant="ghost" size="sm" className="w-fit">
                        <Link href={`/records?patientId=${row.patientId}&tab=labResults`}>
                          {isAr ? "سجل المريض" : "Patient record"} <ExternalLink className="ms-1 h-3.5 w-3.5" aria-hidden="true" />
                        </Link>
                      </Button>
                    ) : null}
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    {!isFrontDesk ? <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{isAr ? "الزيارة" : "Visit"}</dt>
                      <dd className="mt-1">
                        {row.appointmentStart
                          ? formatEvidenceTime(row.appointmentStart, timeZone, locale)
                          : isAr ? "لا يوجد موعد مرتبط" : "No linked appointment"}
                        {row.clinicianName ? ` · ${row.clinicianName}` : ""}
                      </dd>
                    </div> : null}
                    {!isFrontDesk ? <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{isAr ? "الإكمال" : "Completion"}</dt>
                      <dd className="mt-1 flex items-start gap-1.5">
                        <Clock3 className="mt-0.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                        {row.completedAt
                          ? `${formatEvidenceTime(row.completedAt, timeZone, locale)}${
                              row.completionActorName
                                ? ` · ${row.completionActorName}`
                                : isAr
                                  ? " · المنفّذ غير متاح (سجل قديم)"
                                  : " · actor unavailable (legacy)"
                            }`
                          : `${isAr ? "معلّقة منذ" : "Pending since"} ${formatEvidenceTime(row.createdAt, timeZone, locale)}`}
                      </dd>
                    </div> : null}
                    {!isFrontDesk ? <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{isAr ? "المراجعة السريرية" : "Clinical review"}</dt>
                      <dd className="mt-1 flex items-start gap-1.5">
                        <ClipboardCheck className="mt-0.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                        {row.reviewedAt
                          ? `${formatEvidenceTime(row.reviewedAt, timeZone, locale)}${row.reviewedByName ? ` · ${row.reviewedByName}` : ""}`
                          : row.status === "completed"
                            ? isAr ? "بانتظار المراجعة" : "Awaiting review"
                            : isAr ? "بانتظار القيم" : "Waiting for values"}
                      </dd>
                    </div> : null}
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{isAr ? "مسؤول المتابعة" : "Follow-up owner"}</dt>
                      <dd className="mt-1 flex items-start gap-1.5">
                        <UserRoundCheck className="mt-0.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                        {row.followUpStatus === "open"
                          ? `${row.followUpAssigneeName ?? (isAr ? "مُسندة" : "Assigned")}${row.followUpDueAt ? ` · ${isAr ? "الاستحقاق" : "due"} ${formatEvidenceTime(row.followUpDueAt, timeZone, locale)}` : ""}`
                          : row.followUpStatus === "completed"
                            ? `${isAr ? "اكتملت" : "Completed"} ${formatEvidenceTime(row.followUpCompletedAt, timeZone, locale)}${row.followUpOutcome ? ` · ${row.followUpOutcome}` : ""}`
                            : isAr ? "غير مطلوبة" : "Not required"}
                      </dd>
                    </div>
                  </dl>

                  {row.followUpNote ? (
                    <p className="rounded-md bg-muted/60 px-3 py-2 text-sm">
                      <span className="font-medium">{isAr ? "ملاحظة المتابعة:" : "Follow-up note:"}</span> {row.followUpNote}
                    </p>
                  ) : null}

                  {isManager || canCompleteAssignedFollowUp ? (
                    <div className="flex flex-wrap gap-2 border-t border-border pt-4">
                      {isManager && row.status === "pending" ? (
                        <Button
                          size="sm"
                          onClick={() => {
                            setCompletion({
                              resultValue: row.resultValue ?? "",
                              unit: row.unit ?? "",
                              referenceRangeLow: row.referenceRangeLow ?? "",
                              referenceRangeHigh: row.referenceRangeHigh ?? "",
                              resultFlag: row.resultFlag,
                            });
                            setActionPanel({
                              kind: "complete",
                              id: row.id,
                              operationId: crypto.randomUUID(),
                            });
                          }}
                        >
                          {isAr ? "إدخال القيم وإكمال النتيجة" : "Enter values and complete"}
                        </Button>
                      ) : null}
                      {row.status === "completed" &&
                      isReviewer &&
                      (row.resultFlag !== "critical" ||
                        row.followUpStatus !== "not_required") ? (
                        <Button
                          size="sm"
                          disabled={reviewResult.isPending}
                          onClick={() =>
                            reviewResult.mutate({
                              id: row.id,
                              status: "reviewed",
                              operationId: reviewOperationId(row.id),
                            })
                          }
                        >
                          {isAr ? "تمت المراجعة" : "Mark reviewed"}
                        </Button>
                      ) : null}
                      {isManager && row.status !== "pending" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!timeZone || settings.isLoading}
                          onClick={() => {
                            setFollowUpAssignee(row.followUpAssignedTo ?? session?.user?.id ?? "");
                            setFollowUpDueAt(
                              formatDateTimeLocalInputForTimeZone(
                                row.followUpDueAt,
                                timeZone,
                              ),
                            );
                            setFollowUpNote(row.followUpNote ?? "");
                            setActionPanel({
                              kind: "follow_up",
                              id: row.id,
                              operationId: crypto.randomUUID(),
                            });
                          }}
                        >
                          {row.followUpStatus === "open"
                            ? isAr ? "إعادة إسناد المتابعة" : "Reassign follow-up"
                            : isAr ? "إسناد المتابعة" : "Assign follow-up"}
                        </Button>
                      ) : null}
                      {canCompleteAssignedFollowUp ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setFollowUpOutcome("");
                            setActionPanel({
                              kind: "complete_follow_up",
                              id: row.id,
                              operationId: crypto.randomUUID(),
                            });
                          }}
                        >
                          {isAr ? "إكمال المتابعة" : "Complete follow-up"}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}

                  {panelOpen && actionPanel?.kind === "complete" ? (() => {
                    const low = completion.referenceRangeLow.trim();
                    const high = completion.referenceRangeHigh.trim();
                    // A reversed range would mislabel every value against it.
                    const rangeInvalid =
                      low !== "" && high !== "" && Number(low) > Number(high);
                    return (
                    <form
                      className="space-y-4 rounded-lg border border-primary/30 bg-primary/5 p-4"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!completion.resultValue.trim() || rangeInvalid) return;
                        if (completeResult.isPending) return;
                        completeResult.mutate({
                          id: row.id,
                          resultValue: completion.resultValue.trim(),
                          unit: completion.unit.trim() || undefined,
                          referenceRangeLow: completion.referenceRangeLow.trim() || undefined,
                          referenceRangeHigh: completion.referenceRangeHigh.trim() || undefined,
                          resultFlag: completion.resultFlag,
                          operationId: actionPanel.operationId,
                        });
                      }}
                    >
                      <h3 className="font-medium">{isAr ? "إكمال" : "Complete"} {row.testName}</h3>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                        <label className="text-sm font-medium">
                          {isAr ? "قيمة النتيجة" : "Result value"} <span aria-hidden="true">*</span>
                          <Input className="mt-1" required maxLength={128} value={completion.resultValue} onChange={(event) => setCompletion((form) => ({ ...form, resultValue: event.target.value }))} />
                        </label>
                        <label className="text-sm font-medium">
                          {isAr ? "الوحدة" : "Unit"}
                          <Input className="mt-1" maxLength={32} value={completion.unit} onChange={(event) => setCompletion((form) => ({ ...form, unit: event.target.value }))} />
                        </label>
                        <label className="text-sm font-medium">
                          {isAr ? "الحد الأدنى المرجعي" : "Reference low"}
                          <Input className="mt-1" type="number" step="0.001" aria-invalid={rangeInvalid || undefined} value={completion.referenceRangeLow} onChange={(event) => setCompletion((form) => ({ ...form, referenceRangeLow: event.target.value }))} />
                        </label>
                        <label className="text-sm font-medium">
                          {isAr ? "الحد الأعلى المرجعي" : "Reference high"}
                          <Input className="mt-1" type="number" step="0.001" aria-invalid={rangeInvalid || undefined} value={completion.referenceRangeHigh} onChange={(event) => setCompletion((form) => ({ ...form, referenceRangeHigh: event.target.value }))} />
                        </label>
                        <label className="text-sm font-medium">
                          {isAr ? "التصنيف السريري" : "Clinical flag"}
                          <select className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={completion.resultFlag} onChange={(event) => setCompletion((form) => ({ ...form, resultFlag: event.target.value as CompletionForm["resultFlag"] }))}>
                            <option value="unknown">{isAr ? "غير مقيّمة" : "Not assessed"}</option>
                            <option value="normal">{isAr ? "طبيعية" : "Normal"}</option>
                            <option value="abnormal">{isAr ? "غير طبيعية" : "Abnormal"}</option>
                            <option value="critical">{isAr ? "حرجة" : "Critical"}</option>
                          </select>
                        </label>
                      </div>
                      {rangeInvalid ? (
                        <p role="alert" className="text-xs text-destructive">
                          {isAr
                            ? "يجب ألا يتجاوز الحد الأدنى المرجعي الحد الأعلى."
                            : "Reference low must not be greater than reference high."}
                        </p>
                      ) : null}
                      <div className="flex gap-2">
                        <Button type="submit" size="sm" disabled={!completion.resultValue.trim() || rangeInvalid || completeResult.isPending}>
                          {completeResult.isPending
                            ? isAr ? "جارٍ التسجيل…" : "Recording…"
                            : isAr ? "تسجيل الإكمال" : "Record completion"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setActionPanel(null)}>{isAr ? "إلغاء" : "Cancel"}</Button>
                      </div>
                    </form>
                    );
                  })() : null}

                  {panelOpen && actionPanel?.kind === "follow_up" ? (
                    <form
                      className="space-y-4 rounded-lg border border-primary/30 bg-primary/5 p-4"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (
                          !followUpAssignee ||
                          (followUpDueRequired && !followUpDueAt) ||
                          followUpDueInvalid ||
                          (followUpNoteRequired && !followUpNote.trim())
                        ) return;
                        assignFollowUp.mutate({
                          id: row.id,
                          assigneeId: followUpAssignee,
                          dueAt: followUpDueInstant?.toISOString(),
                          note: followUpNote.trim() || undefined,
                          operationId: actionPanel.operationId,
                        });
                      }}
                    >
                      <h3 className="font-medium">{isAr ? "إسناد المتابعة" : "Own the follow-up"}</h3>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="text-sm font-medium">
                          {isAr ? "الزميل المسؤول" : "Assigned teammate"} <span aria-hidden="true">*</span>
                          <select required disabled={assignees.isLoading || Boolean(assignees.error)} className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={followUpAssignee} onChange={(event) => setFollowUpAssignee(event.target.value)}>
                            <option value="">
                              {assignees.isLoading
                                ? isAr ? "جارٍ تحميل الفريق…" : "Loading teammates…"
                                : assignees.error
                                  ? isAr ? "تعذّر تحميل الفريق" : "Unable to load teammates"
                                  : isAr ? "اختر زميلاً" : "Choose a teammate"}
                            </option>
                            {assignees.data?.map((person) => (
                              <option key={person.id} value={person.id}>{person.name} · {person.role.replaceAll("_", " ")}</option>
                            ))}
                          </select>
                          {assignees.error ? (
                            <button
                              type="button"
                              className="mt-1 text-xs text-destructive underline"
                              onClick={() => void assignees.refetch()}
                            >
                              {isAr ? "إعادة تحميل الفريق" : "Retry loading teammates"}
                            </button>
                          ) : null}
                        </label>
                        <label className="text-sm font-medium">
                          {isAr ? "تاريخ ووقت الاستحقاق" : "Due date and time"} {followUpDueRequired ? <span aria-hidden="true">*</span> : null}
                          <Input className="mt-1" type="datetime-local" required={followUpDueRequired} value={followUpDueAt} onChange={(event) => setFollowUpDueAt(event.target.value)} />
                        </label>
                      </div>
                      <label className="block text-sm font-medium">
                        {isAr ? "تعليمات المتابعة" : "Follow-up instructions"} {followUpNoteRequired ? <span aria-hidden="true">*</span> : null}
                        <Textarea className="mt-1" required={followUpNoteRequired} maxLength={1000} value={followUpNote} onChange={(event) => setFollowUpNote(event.target.value)} placeholder={isAr ? "الاتصال بالمالك، إعادة الفحص، إرشادات الدواء…" : "Call owner, repeat test, medication guidance…"} />
                      </label>
                      <p className="text-xs text-muted-foreground">
                        {isAr
                          ? "يبقى هذا الإسناد مرتبطاً بنتيجة المختبر حتى بعد إغلاق الزيارة."
                          : "This assignment stays with the lab result even after the encounter is closed."}
                      </p>
                      {followUpDueInvalid ? (
                        <p role="alert" className="text-xs text-destructive">
                          {isAr
                            ? "اختر وقتاً صالحاً بتوقيت العيادة. لا يمكن استخدام الأوقات التي يتخطاها التوقيت الصيفي."
                            : "Choose a valid clinic-local time. Times skipped by daylight saving cannot be used."}
                        </p>
                      ) : null}
                      <div className="flex gap-2">
                        <Button type="submit" size="sm" disabled={!followUpAssignee || (followUpDueRequired && !followUpDueAt) || followUpDueInvalid || (followUpNoteRequired && !followUpNote.trim()) || assignFollowUp.isPending}>
                          {assignFollowUp.isPending
                            ? isAr ? "جارٍ الإسناد…" : "Assigning…"
                            : isAr ? "حفظ الإسناد" : "Save ownership"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setActionPanel(null)}>{isAr ? "إلغاء" : "Cancel"}</Button>
                      </div>
                    </form>
                  ) : null}

                  {panelOpen && actionPanel?.kind === "complete_follow_up" ? (
                    <form
                      className="space-y-4 rounded-lg border border-primary/30 bg-primary/5 p-4"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (followUpOutcome.trim().length < 3) return;
                        completeFollowUp.mutate({
                          id: row.id,
                          outcome: followUpOutcome.trim(),
                          operationId: actionPanel.operationId,
                        });
                      }}
                    >
                      <h3 className="font-medium">{isAr ? "تسجيل نتيجة المتابعة" : "Record follow-up outcome"}</h3>
                      <label className="block text-sm font-medium">
                        {isAr ? "ما الذي تم إنجازه؟" : "What was completed?"} <span aria-hidden="true">*</span>
                        <Textarea
                          className="mt-1"
                          required
                          minLength={3}
                          maxLength={1000}
                          value={followUpOutcome}
                          onChange={(event) => setFollowUpOutcome(event.target.value)}
                          placeholder={isAr ? "تم التواصل مع المالك؛ حُجز موعد لإعادة الفحص في…" : "Owner reached; repeat test booked for…"}
                        />
                      </label>
                      <div className="flex gap-2">
                        <Button type="submit" size="sm" disabled={followUpOutcome.trim().length < 3 || completeFollowUp.isPending}>
                          {completeFollowUp.isPending
                            ? isAr ? "جارٍ التسجيل…" : "Recording…"
                            : isAr ? "تسجيل الإكمال" : "Record completion"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setActionPanel(null)}>{isAr ? "إلغاء" : "Cancel"}</Button>
                      </div>
                    </form>
                  ) : null}

                  {!isFrontDesk ? (
                    <LabResultHistory resultId={row.id} timeZone={timeZone} />
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

    </div>
  );
}

export default function LabResultsInboxPage() {
  return (
    <Suspense fallback={<LabResultsLoading />}>
      <LabResultsInboxContent />
    </Suspense>
  );
}

"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Loader2,
  Mail,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Syringe,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/common/empty-state";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatDate, formatDateTime, formatNumber, useTranslation } from "@/lib/i18n";

const MAX_BATCH_SIZE = 100;

function canOperateRecalls(role?: string | null): boolean {
  return (
    role === "admin" || role === "veterinarian" || role === "front_desk"
  );
}

function clinicalDate(value: string, locale: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return formatDate(date, locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function VaccinationRecallsPage() {
  const { data: session, status: sessionStatus } = useSession();
  const canOperate = canOperateRecalls(session?.user?.role);
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const utils = trpc.useUtils();
  const preview = trpc.notifications.getVaccinationRecallPreview.useQuery(
    undefined,
    { enabled: sessionStatus === "authenticated" && canOperate }
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const eligibleRecipients = useMemo(
    () =>
      preview.data?.recipients.filter(
        (recipient) => recipient.status === "eligible"
      ) ?? [],
    [preview.data]
  );
  const selectedEligibleIds = eligibleRecipients
    .map((recipient) => recipient.patientId)
    .filter((patientId) => selected.has(patientId))
    .slice(0, MAX_BATCH_SIZE);
  const selectedEligibleCount = eligibleRecipients.filter((recipient) =>
    selected.has(recipient.patientId)
  ).length;
  const batchFull = selectedEligibleCount >= MAX_BATCH_SIZE;
  const allEligibleSelected =
    eligibleRecipients.length > 0 &&
    eligibleRecipients
      .slice(0, MAX_BATCH_SIZE)
      .every((recipient) => selected.has(recipient.patientId));

  const sendReminders = trpc.notifications.sendVaccinationReminders.useMutation({
    onSuccess: async (result) => {
      setSelected(new Set());
      await utils.notifications.getVaccinationRecallPreview.invalidate();
      const summary = (
        isAr
          ? [
              `تم إرسال ${result.sent}`,
              result.deduped ? `${result.deduped} سبق التعامل معها` : null,
              result.blocked ? `${result.blocked} محظورة` : null,
              result.failed ? `${result.failed} فشلت` : null,
            ]
          : [
              `${result.sent} sent`,
              result.deduped ? `${result.deduped} already handled` : null,
              result.blocked ? `${result.blocked} blocked` : null,
              result.failed ? `${result.failed} failed` : null,
            ]
      )
        .filter(Boolean)
        .join(" · ");
      if (result.failed > 0) toast.error(summary);
      else toast.success(summary);
    },
    onError: (error) => toast.error(error.message),
  });

  const sendPatients = async (patientIds: string[]) => {
    if (patientIds.length === 0 || sendReminders.isPending) return;
    const count = patientIds.length;
    if (
      !(await confirm({
        title: isAr ? "إرسال تذكيرات التطعيم؟" : "Send vaccination reminders?",
        description: isAr
          ? `سيتم إرسال تذكيرات التطعيم إلى ${count === 1 ? "مريض واحد" : count === 2 ? "مريضَين" : count <= 10 ? `${count} مرضى` : `${count} مريضًا`} الآن عبر القناة المتاحة لكل عميل، وتُسجَّل في سجل التواصل.`
          : `Send vaccination reminders to ${count} ${count === 1 ? "patient" : "patients"} now? Delivery will use each client's eligible channel and will be logged in Communications.`,
        confirmLabel: isAr ? "إرسال الآن" : "Send now",
      }))
    ) {
      return;
    }
    sendReminders.mutate({ patientIds });
  };

  if (sessionStatus === "loading") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-5 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {isAr ? "جارٍ التحقق من صلاحية الاستدعاءات..." : "Checking recall access..."}
      </div>
    );
  }

  if (!canOperate) {
    return (
      <EmptyState
        icon={ShieldCheck}
        title={isAr ? "استدعاءات التطعيم مقيّدة" : "Vaccination recalls are restricted"}
        description={
          isAr
            ? "يمكن للمسؤولين والأطباء البيطريين وموظفي الاستقبال مراجعة الاستدعاءات وإرسالها."
            : "Administrators, veterinarians, and front desk staff can review and send recalls."
        }
      />
    );
  }

  if (preview.isLoading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-5 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {isAr ? "جارٍ إعداد معاينة الاستدعاءات..." : "Building the recall preview..."}
      </div>
    );
  }

  if (preview.error || !preview.data) {
    return (
      <EmptyState
        icon={AlertTriangle}
        title={isAr ? "تعذّر تحميل استدعاءات التطعيم" : "Could not load vaccination recalls"}
        description={
          preview.error?.message ??
          (isAr ? "لم تُرجع المعاينة أي بيانات." : "The preview returned no data.")
        }
        action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => preview.refetch() }}
      />
    );
  }

  const data = preview.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">
            {isAr ? "استدعاءات التطعيم" : "Vaccination recalls"}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {isAr
              ? "راجع المرضى المتأخرين قبل الإرسال. تُحظر تلقائيًا السجلات التجريبية وجهات الاتصال المحجوزة وطلبات إلغاء الاشتراك والإيقاف والإرسال المكرر."
              : "Review overdue patients before anything sends. Sample records, reserved contacts, opt-outs, suppressions, and repeat sends are blocked automatically."}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={() => preview.refetch()}
          disabled={preview.isFetching || sendReminders.isPending}
        >
          <RefreshCw
            className={`h-4 w-4 ${preview.isFetching ? "animate-spin" : ""}`}
          />
          {isAr ? "تحديث المعاينة" : "Refresh preview"}
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <RecallMetric
          label={isAr ? "مرضى متأخرون" : "Overdue patients"}
          value={formatNumber(data.total, locale)}
          icon={Syringe}
        />
        <RecallMetric
          label={isAr ? "جاهز للإرسال" : "Ready to send"}
          value={formatNumber(data.eligible, locale)}
          icon={CheckCircle2}
        />
        <RecallMetric
          label={isAr ? "محظور" : "Blocked"}
          value={formatNumber(data.blocked, locale)}
          icon={AlertTriangle}
        />
        <RecallMetric
          label={isAr ? "تم تذكيرهم مسبقًا" : "Already reminded"}
          value={formatNumber(data.alreadySent, locale)}
          icon={Clock3}
        />
      </div>

      <Card>
        <CardHeader className="gap-4 sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
          <div>
            <CardTitle>{isAr ? "معاينة المستلمين" : "Recipient preview"}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {isAr ? (
                <>
                  اختر حتى {MAX_BATCH_SIZE} مريضًا مؤهلًا. الإرسال إجراء متعمَّد
                  دائمًا ويتطلب التأكيد. لا تُرسَل مجموعة التطعيمات المتأخرة نفسها
                  إلا مرة واحدة، وأي تطعيم يتأخر أو يُسجَّل حديثًا ينشئ استدعاءً
                  جديدًا.
                </>
              ) : (
                <>
                  Select up to {MAX_BATCH_SIZE} eligible patients. Sending is always
                  a deliberate action and requires confirmation. The same exact
                  overdue-vaccine set can only be sent once; a newly overdue or
                  newly recorded vaccine creates a new recall snapshot.
                </>
              )}
            </p>
          </div>
          <Button
            className="gap-2"
            disabled={selectedEligibleIds.length === 0 || sendReminders.isPending}
            onClick={() => sendPatients(selectedEligibleIds)}
          >
            {sendReminders.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            {isAr ? (
              <>إرسال المحدد ({selectedEligibleIds.length})</>
            ) : (
              <>Send selected ({selectedEligibleIds.length})</>
            )}
          </Button>
        </CardHeader>
        <CardContent>
          {data.recipients.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title={isAr ? "لا توجد استدعاءات تطعيم متأخرة" : "No overdue vaccination recalls"}
              description={
                isAr
                  ? "سيظهر هنا المرضى النشطون الذين فات موعد آخر تطعيم مستحق لهم."
                  : "Active patients with a latest vaccination due date in the past will appear here."
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-sm">
                <thead>
                  <tr className="border-b border-border text-start text-muted-foreground">
                    <th className="w-10 py-3 pe-3 font-medium">
                      <Checkbox
                        aria-label={
                          isAr
                            ? "تحديد جميع مستلمي الاستدعاء المؤهلين"
                            : "Select all eligible recall recipients"
                        }
                        checked={allEligibleSelected}
                        disabled={eligibleRecipients.length === 0 || sendReminders.isPending}
                        onChange={(event) => {
                          if (event.target.checked) {
                            setSelected(
                              new Set(
                                eligibleRecipients
                                  .slice(0, MAX_BATCH_SIZE)
                                  .map((recipient) => recipient.patientId)
                              )
                            );
                          } else {
                            setSelected(new Set());
                          }
                        }}
                      />
                    </th>
                    <th className="py-3 pe-4 font-medium">{isAr ? "المريض / العميل" : "Patient / client"}</th>
                    <th className="py-3 pe-4 font-medium">{isAr ? "التطعيمات المتأخرة" : "Overdue vaccines"}</th>
                    <th className="py-3 pe-4 font-medium">{isAr ? "قناة الإرسال" : "Delivery"}</th>
                    <th className="py-3 pe-4 font-medium">{isAr ? "الأهلية" : "Eligibility"}</th>
                    <th className="py-3 text-end font-medium">{isAr ? "إجراء" : "Action"}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recipients.map((recipient) => {
                    const eligible = recipient.status === "eligible";
                    return (
                      <tr
                        key={recipient.patientId}
                        className="border-b border-border align-top last:border-0"
                      >
                        <td className="py-4 pe-3">
                          <Checkbox
                            aria-label={
                              isAr
                                ? `تحديد ${recipient.patientName}`
                                : `Select ${recipient.patientName}`
                            }
                            checked={eligible && selected.has(recipient.patientId)}
                            // Past the batch cap a tick was accepted but then
                            // silently dropped from the send; block it instead.
                            disabled={
                              !eligible ||
                              sendReminders.isPending ||
                              (batchFull && !selected.has(recipient.patientId))
                            }
                            title={
                              eligible && batchFull && !selected.has(recipient.patientId)
                                ? isAr
                                  ? `الحد الأقصى ${MAX_BATCH_SIZE} مريض في كل دفعة`
                                  : `Up to ${MAX_BATCH_SIZE} patients per batch`
                                : undefined
                            }
                            onChange={(event) =>
                              setSelected((current) => {
                                const next = new Set(current);
                                if (event.target.checked) next.add(recipient.patientId);
                                else next.delete(recipient.patientId);
                                return next;
                              })
                            }
                          />
                        </td>
                        <td className="py-4 pe-4">
                          <Link
                            href={`/patients/${recipient.patientId}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {recipient.patientName}
                          </Link>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {recipient.clientName}
                          </p>
                        </td>
                        <td className="py-4 pe-4">
                          <ul className="space-y-1">
                            {recipient.vaccines.map((vaccine) => (
                              <li key={vaccine.recordId}>
                                <span className="font-medium">
                                  {vaccine.vaccineName}
                                </span>{" "}
                                <span className="text-xs text-muted-foreground">
                                  {isAr ? "مستحق" : "due"} {clinicalDate(vaccine.nextDueDate, locale)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </td>
                        <td className="py-4 pe-4">
                          {recipient.channel === "sms" ? (
                            <Badge variant="info" className="gap-1">
                              <MessageSquare className="h-3 w-3" /> {isAr ? "رسالة نصية" : "SMS"}
                            </Badge>
                          ) : recipient.channel === "email" ? (
                            <Badge variant="secondary" className="gap-1">
                              <Mail className="h-3 w-3" /> {isAr ? "بريد إلكتروني" : "Email"}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                          {eligible && recipient.blockMessage ? (
                            <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                              {recipient.blockMessage}
                            </p>
                          ) : null}
                        </td>
                        <td className="py-4 pe-4">
                          {eligible ? (
                            <Badge variant="success">{isAr ? "جاهز" : "Ready"}</Badge>
                          ) : recipient.status === "already_sent" ? (
                            <div>
                              <Badge variant="outline">{isAr ? "تم التذكير مسبقًا" : "Already reminded"}</Badge>
                              {recipient.lastSentAt ? (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {formatDateTime(recipient.lastSentAt, locale)}
                                </p>
                              ) : null}
                            </div>
                          ) : (
                            <div className="max-w-xs">
                              <Badge variant="warning">{isAr ? "محظور" : "Blocked"}</Badge>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {recipient.blockMessage}
                              </p>
                            </div>
                          )}
                        </td>
                        <td className="py-4 text-end">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!eligible || sendReminders.isPending}
                            onClick={() => sendPatients([recipient.patientId])}
                          >
                            {isAr ? "إرسال" : "Send"}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function RecallMetric({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: React.ElementType;
}) {
  return (
    <Card>
      <CardContent className="flex items-center gap-3 p-5">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-muted">
          <Icon className="h-5 w-5 text-muted-foreground" />
        </div>
        <div>
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="text-2xl font-semibold tracking-tight">{value}</p>
        </div>
      </CardContent>
    </Card>
  );
}

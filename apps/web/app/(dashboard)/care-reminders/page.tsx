"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Clock3,
  Loader2,
  Mail,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/common/empty-state";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, formatDateTime, formatNumber, useTranslation } from "@/lib/i18n";

type ReminderStatusFilter = "open" | "completed" | "dismissed";
type ReminderDueFilter = "all" | "overdue" | "upcoming";
type OutreachChannel = "email" | "sms";
const MAX_DISMISS_SELECTION = 100;

type OutreachTarget = {
  reminderId: string;
  clientName: string;
  clientEmail: string | null;
  clientPhone: string | null;
  clientSmsConsent: boolean;
  patientName: string;
  title: string;
  dueDate: string;
};

function canManage(role?: string | null): boolean {
  return ["admin", "veterinarian", "technician", "front_desk"].includes(
    role ?? "",
  );
}

function displayDate(value: string, locale: string = "en"): string {
  return formatDate(new Date(`${value}T12:00:00Z`), locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

const DUE_FILTER_LABELS: Record<ReminderDueFilter, { en: string; ar: string }> = {
  all: { en: "All", ar: "الكل" },
  overdue: { en: "Overdue", ar: "متأخرة" },
  upcoming: { en: "Upcoming", ar: "قادمة" },
};

export default function CareRemindersPage() {
  const { data: session } = useSession();
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const outreachPanelRef = useRef<HTMLDivElement>(null);
  const dismissPanelRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<ReminderStatusFilter>("open");
  const [due, setDue] = useState<ReminderDueFilter>("all");
  const [showCreate, setShowCreate] = useState(false);
  const [patientQuery, setPatientQuery] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<{
    id: string;
    name: string;
    clientName: string;
  } | null>(null);
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showDismiss, setShowDismiss] = useState(false);
  const [dismissalReason, setDismissalReason] = useState("");
  const [outreachTarget, setOutreachTarget] = useState<OutreachTarget | null>(
    null,
  );
  const [outreachChannel, setOutreachChannel] =
    useState<OutreachChannel>("email");
  const outreachRequestId = useRef<string | null>(null);
  // Keep the current list on screen while a new filter loads; without this
  // every filter click blanked the whole page to a loading spinner.
  const query = trpc.careReminders.list.useQuery(
    { status, due, limit: 1000 },
    { placeholderData: (previous) => previous },
  );
  const patientSearch = trpc.patients.search.useQuery(
    { query: patientQuery, status: "active" },
    {
      enabled:
        showCreate && !selectedPatient && patientQuery.trim().length >= 2,
    },
  );
  const update = trpc.careReminders.setCompleted.useMutation({
    onSuccess: async (_, variables) => {
      await utils.careReminders.list.invalidate();
      toast.success(
        variables.completed
          ? isAr
            ? "تم إكمال التذكير"
            : "Reminder completed"
          : isAr
            ? "تمت إعادة فتح التذكير"
            : "Reminder reopened",
      );
    },
    onError: (error) => toast.error(error.message),
  });
  const dismiss = trpc.careReminders.setDismissed.useMutation({
    onSuccess: async (_, variables) => {
      setSelectedIds(new Set());
      setShowDismiss(false);
      setDismissalReason("");
      await utils.careReminders.list.invalidate();
      toast.success(
        variables.dismissed
          ? isAr
            ? `تم استبعاد ${variables.items.length} من التذكيرات غير الصالحة`
            : `${variables.items.length} invalid reminder${variables.items.length === 1 ? "" : "s"} dismissed`
          : isAr
            ? "تمت استعادة التذكير"
            : "Reminder restored",
      );
    },
    onError: (error) => toast.error(error.message),
  });
  const sendOutreach = trpc.careReminders.sendOutreach.useMutation({
    onSuccess: (_, variables) => {
      outreachRequestId.current = null;
      setOutreachTarget(null);
      toast.success(
        isAr
          ? `تم إرسال تذكير الرعاية عبر ${variables.channel === "sms" ? "رسالة نصية" : "البريد الإلكتروني"} وتسجيله في صندوق الرسائل`
          : `Care reminder sent by ${variables.channel === "sms" ? "text" : "email"} and recorded in the inbox`,
      );
      utils.communications.listConversations.invalidate();
    },
    onError: (error) => {
      if (
        error.data?.code === "BAD_REQUEST" ||
        error.data?.code === "PRECONDITION_FAILED" ||
        error.data?.code === "NOT_FOUND"
      ) {
        outreachRequestId.current = null;
      }
      toast.error(error.message);
    },
  });
  const manageable = canManage(session?.user?.role);
  const create = trpc.careReminders.create.useMutation({
    onSuccess: async () => {
      setShowCreate(false);
      setPatientQuery("");
      setSelectedPatient(null);
      setTitle("");
      setDueDate("");
      setNotes("");
      setStatus("open");
      setDue("all");
      await utils.careReminders.list.invalidate();
      toast.success(isAr ? "تمت إضافة تذكير الرعاية" : "Care reminder added");
    },
    onError: (error) => toast.error(error.message),
  });

  useEffect(() => {
    setSelectedIds(new Set());
    setShowDismiss(false);
    setDismissalReason("");
  }, [status, due]);

  // The composer and dismissal panels render above the table; when opened
  // from a row far down the list they appeared off-screen and the click
  // looked like it did nothing.
  const outreachReminderId = outreachTarget?.reminderId ?? null;
  useEffect(() => {
    if (outreachReminderId) {
      outreachPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [outreachReminderId]);
  useEffect(() => {
    if (showDismiss) {
      dismissPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [showDismiss]);

  if (query.isLoading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-5 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />{" "}
        {isAr ? "جارٍ تحميل تذكيرات الرعاية..." : "Loading care reminders..."}
      </div>
    );
  }

  if (query.error || !query.data) {
    return (
      <EmptyState
        icon={AlertTriangle}
        title={isAr ? "تعذّر تحميل تذكيرات الرعاية" : "Could not load care reminders"}
        description={
          query.error?.message ??
          (isAr ? "لم تُرجع قائمة التذكيرات أي بيانات." : "The reminder queue returned no data.")
        }
        action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => query.refetch() }}
      />
    );
  }

  const { counts, items, today } = query.data;
  const selectedItems = items.filter((item) => selectedIds.has(item.id));
  const canSendOutreach =
    Boolean(outreachTarget) &&
    (outreachChannel === "email"
      ? Boolean(outreachTarget?.clientEmail)
      : Boolean(
          outreachTarget?.clientPhone && outreachTarget.clientSmsConsent,
        )) &&
    !sendOutreach.isPending;
  const outreachSubject = outreachTarget
    ? `Care Reminder for ${outreachTarget.patientName}`
    : "";
  const outreachContent = outreachTarget
    ? `Hello ${outreachTarget.clientName},\n\nThis is a reminder from our veterinary team about ${outreachTarget.patientName}: ${outreachTarget.title}. The reminder date is ${displayDate(outreachTarget.dueDate, "en")}. Please contact us if you have questions or would like to schedule.`
    : "";

  function openOutreach(item: (typeof items)[number]) {
    const channel: OutreachChannel = item.clientEmail
      ? "email"
      : item.clientSmsConsent && item.clientPhone
        ? "sms"
        : "email";
    setOutreachTarget({
      reminderId: item.id,
      clientName: item.clientName,
      clientEmail: item.clientEmail,
      clientPhone: item.clientPhone,
      clientSmsConsent: item.clientSmsConsent,
      patientName: item.patientName,
      title: item.title,
      dueDate: item.dueDate,
    });
    setOutreachChannel(channel);
    outreachRequestId.current = null;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">
            {isAr ? "تذكيرات الرعاية" : "Care reminders"}
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {isAr
              ? "مهام متابعة داخلية لكل مريض. هذه القائمة لا ترسل أي بريد أو رسالة نصية تلقائيًا؛ التواصل مع العميل إجراء منفصل ومتعمَّد بفحوصات الموافقة الخاصة به."
              : "Internal follow-up work for each patient. This queue never sends an email or text automatically; client outreach remains a separate, deliberate action with its own consent checks."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link href="/recalls">{isAr ? "استدعاءات التطعيم" : "Vaccination recalls"}</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/schedule">{isAr ? "تذكيرات المواعيد" : "Appointment reminders"}</Link>
          </Button>
          {manageable ? (
            <Button className="gap-2" onClick={() => setShowCreate(true)}>
              <Plus className="h-4 w-4" /> {isAr ? "إضافة تذكير" : "Add reminder"}
            </Button>
          ) : null}
        </div>
      </div>

      {showCreate ? (
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle>{isAr ? "إضافة تذكير داخلي" : "Add an internal reminder"}</CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">
                {isAr
                  ? "اختر مريضًا نشطًا. الحفظ يضيف مهمة للعيادة فقط ولا يتواصل مع العميل."
                  : "Choose an active patient. Saving adds clinic work only and does not contact the client."}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label={isAr ? "إغلاق نموذج التذكير" : "Close reminder form"}
              onClick={() => setShowCreate(false)}
            >
              <X className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-4 md:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !selectedPatient ||
                  !title.trim() ||
                  !dueDate ||
                  create.isPending
                )
                  return;
                create.mutate({
                  patientId: selectedPatient.id,
                  title: title.trim(),
                  dueDate,
                  notes: notes.trim() || undefined,
                });
              }}
            >
              <div className="space-y-2 md:col-span-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="care-reminder-patient"
                >
                  {isAr ? "المريض" : "Patient"}
                </label>
                {selectedPatient ? (
                  <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                    <div>
                      <p className="text-sm font-medium">
                        {selectedPatient.name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {selectedPatient.clientName}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSelectedPatient(null);
                        setPatientQuery("");
                      }}
                    >
                      {isAr ? "تغيير" : "Change"}
                    </Button>
                  </div>
                ) : (
                  <>
                    <Input
                      id="care-reminder-patient"
                      value={patientQuery}
                      onChange={(event) => setPatientQuery(event.target.value)}
                      placeholder={
                        isAr
                          ? "ابحث في المرضى النشطين أو الملّاك"
                          : "Search active patients or owners"
                      }
                      autoComplete="off"
                    />
                    {patientSearch.isFetching ? (
                      <p className="text-xs text-muted-foreground">
                        {isAr ? "جارٍ البحث..." : "Searching..."}
                      </p>
                    ) : null}
                    {patientSearch.error ? (
                      <p className="text-xs text-destructive" role="alert">
                        {isAr
                          ? "تعذّر البحث عن المرضى. حاول مرة أخرى."
                          : "Patient search failed. Please try again."}
                      </p>
                    ) : null}
                    {patientQuery.trim().length >= 2 &&
                    !patientSearch.isFetching &&
                    !patientSearch.error &&
                    patientSearch.data?.length === 0 ? (
                      <p className="text-xs text-muted-foreground" role="status">
                        {isAr
                          ? "لا يوجد مريض نشط يطابق البحث."
                          : "No active patients match this search."}
                      </p>
                    ) : null}
                    {patientSearch.data?.length ? (
                      <div className="max-h-44 overflow-y-auto rounded-md border border-border">
                        {patientSearch.data.map((patient) => (
                          <button
                            key={patient.id}
                            type="button"
                            className="block w-full border-b border-border px-3 py-2 text-start last:border-0 hover:bg-accent"
                            onClick={() =>
                              setSelectedPatient({
                                id: patient.id,
                                name: patient.name,
                                clientName:
                                  [
                                    patient.clientFirstName,
                                    patient.clientLastName,
                                  ]
                                    .filter(Boolean)
                                    .join(" ") || (isAr ? "العميل" : "Client"),
                              })
                            }
                          >
                            <span className="text-sm font-medium">
                              {patient.name}
                            </span>
                            <span className="ms-2 text-xs text-muted-foreground">
                              {[patient.clientFirstName, patient.clientLastName]
                                .filter(Boolean)
                                .join(" ")}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="care-reminder-title"
                >
                  {isAr ? "التذكير" : "Reminder"}
                </label>
                <Input
                  id="care-reminder-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={255}
                  required
                />
              </div>
              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="care-reminder-date"
                >
                  {isAr ? "تاريخ الاستحقاق" : "Due date"}
                </label>
                <Input
                  id="care-reminder-date"
                  type="date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                  required
                />
              </div>
              <div className="space-y-2 md:col-span-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="care-reminder-notes"
                >
                  {isAr ? "ملاحظات (اختياري)" : "Notes (optional)"}
                </label>
                <Textarea
                  id="care-reminder-notes"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  maxLength={4000}
                />
              </div>
              <div className="flex justify-end gap-2 md:col-span-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowCreate(false)}
                >
                  {isAr ? "إلغاء" : "Cancel"}
                </Button>
                <Button
                  type="submit"
                  disabled={
                    !selectedPatient ||
                    !title.trim() ||
                    !dueDate ||
                    create.isPending
                  }
                >
                  {create.isPending ? (
                    <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  ) : null}
                  {isAr ? "حفظ التذكير" : "Save reminder"}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {showDismiss && selectedItems.length > 0 ? (
        <div ref={dismissPanelRef} className="scroll-mt-4">
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle>{isAr ? "استبعاد التذكيرات غير الصالحة" : "Dismiss invalid reminders"}</CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">
                {isAr
                  ? `تم تحديد ${selectedItems.length}. ستخرج من القائمة النشطة وتبقى في عرض المستبعدات القابل للتدقيق.`
                  : `${selectedItems.length} selected. They will leave the active queue but remain in an auditable dismissed view.`}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label={isAr ? "إغلاق نموذج الاستبعاد" : "Close dismissal form"}
              onClick={() => setShowDismiss(false)}
            >
              <X className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (dismissalReason.trim().length < 3 || dismiss.isPending) return;
                dismiss.mutate({
                  dismissed: true,
                  reason: dismissalReason.trim(),
                  items: selectedItems.map((item) => ({
                    id: item.id,
                    expectedUpdatedAt: item.updatedAt.toISOString(),
                  })),
                });
              }}
            >
              <label className="block space-y-2 text-sm font-medium">
                {isAr ? "لماذا هذه التذكيرات غير صالحة؟" : "Why are these reminders invalid?"}
                <Textarea
                  value={dismissalReason}
                  onChange={(event) => setDismissalReason(event.target.value)}
                  minLength={3}
                  maxLength={500}
                  required
                  placeholder={
                    isAr
                      ? "مثال: تذكيرات مكررة من عملية استيراد"
                      : "For example: duplicate reminders from an import"
                  }
                />
              </label>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowDismiss(false)}
                >
                  {isAr ? "إلغاء" : "Cancel"}
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={
                    dismissalReason.trim().length < 3 || dismiss.isPending
                  }
                >
                  {dismiss.isPending ? (
                    <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Trash2 className="me-2 h-4 w-4" />
                  )}
                  {isAr ? `استبعاد ${selectedItems.length}` : `Dismiss ${selectedItems.length}`}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
        </div>
      ) : null}

      {outreachTarget ? (
        <div ref={outreachPanelRef} className="scroll-mt-4">
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle>
                {isAr ? `التواصل مع ${outreachTarget.clientName}` : `Contact ${outreachTarget.clientName}`}
              </CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">
                {isAr
                  ? "الإرسال إجراء متعمَّد ومنفصل عن إكمال التذكير الداخلي. تُطبَّق حماية إيقاف البريد وموافقة الرسائل النصية والمرسِل وساعات الهدوء قبل التسليم."
                  : "Sending is deliberate and separate from completing the internal reminder. Email suppression, SMS consent, sender, and quiet-hour protections are applied before delivery."}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label={isAr ? "إغلاق نافذة التواصل" : "Close outreach composer"}
              onClick={() => {
                outreachRequestId.current = null;
                setOutreachTarget(null);
              }}
            >
              <X className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!canSendOutreach) return;
                outreachRequestId.current ??= crypto.randomUUID();
                sendOutreach.mutate({
                  reminderId: outreachTarget.reminderId,
                  channel: outreachChannel,
                  requestId: outreachRequestId.current,
                });
              }}
            >
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={outreachChannel === "email" ? "default" : "outline"}
                  disabled={!outreachTarget.clientEmail}
                  onClick={() => {
                    outreachRequestId.current = null;
                    setOutreachChannel("email");
                  }}
                >
                  <Mail className="me-2 h-4 w-4" />
                  {isAr ? "البريد الإلكتروني" : "Email"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={outreachChannel === "sms" ? "default" : "outline"}
                  disabled={
                    !outreachTarget.clientPhone ||
                    !outreachTarget.clientSmsConsent
                  }
                  onClick={() => {
                    outreachRequestId.current = null;
                    setOutreachChannel("sms");
                  }}
                >
                  <MessageSquare className="me-2 h-4 w-4" />
                  {isAr ? "رسالة نصية" : "Text"}
                </Button>
              </div>
              {!outreachTarget.clientEmail &&
              (!outreachTarget.clientPhone ||
                !outreachTarget.clientSmsConsent) ? (
                <p className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  {isAr
                    ? "لا يوجد لهذا العميل بريد إلكتروني صالح ولا رقم جوال بموافقة على الرسائل النصية. حدّث سجل العميل قبل الإرسال."
                    : "This client has no deliverable email and no SMS-consented phone number. Update the client record before sending outreach."}
                </p>
              ) : null}
              {outreachChannel === "email" ? (
                <div className="space-y-2 text-sm font-medium">
                  <p>{isAr ? "الموضوع" : "Subject"}</p>
                  <div className="rounded-md border border-border bg-muted/30 px-3 py-2 font-normal">
                    {outreachSubject}
                  </div>
                </div>
              ) : null}
              <div className="space-y-2 text-sm font-medium">
                <p>{isAr ? "معاينة القالب" : "Template preview"}</p>
                <div className="min-h-36 whitespace-pre-wrap rounded-md border border-border bg-muted/30 px-3 py-2 font-normal">
                  {outreachContent}
                </div>
                <p className="text-xs font-normal text-muted-foreground">
                  {isAr
                    ? "تُنشأ صياغة التذكير على الخادم ولا يمكن تحويلها إلى بريد خارجي حر."
                    : "Reminder wording is generated server-side and cannot be changed into free-form external email."}
                </p>
              </div>
              <div className="flex justify-end">
                <Button type="submit" disabled={!canSendOutreach}>
                  {sendOutreach.isPending ? (
                    <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="me-2 h-4 w-4" />
                  )}
                  {isAr
                    ? outreachChannel === "sms"
                      ? "إرسال رسالة نصية"
                      : "إرسال بريد إلكتروني"
                    : `Send ${outreachChannel === "sms" ? "text" : "email"}`}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label={isAr ? "مفتوحة" : "Open"} value={formatNumber(counts.open, locale)} icon={BellRing} />
        <Metric
          label={isAr ? "مستحقة أو متأخرة" : "Due or overdue"}
          value={formatNumber(counts.overdue, locale)}
          icon={Clock3}
        />
        <Metric
          label={isAr ? "قادمة" : "Upcoming"}
          value={formatNumber(counts.upcoming, locale)}
          icon={CheckCircle2}
        />
        <Metric
          label={isAr ? "مستبعدة" : "Dismissed"}
          value={formatNumber(counts.dismissed, locale)}
          icon={Trash2}
        />
      </div>

      <Card>
        <CardHeader className="gap-4 sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
          <div>
            <CardTitle>{isAr ? "قائمة متابعة المرضى" : "Patient follow-up queue"}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {isAr
                ? "تستخدم تواريخ الاستحقاق يوم العيادة. تحتفظ المهام المستوردة بهوية مصدرها حتى لا تتكرر عند إعادة الترحيل."
                : "Due dates use the practice day. Imported tasks retain source identity so retrying a migration cannot duplicate them."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={status === "open" ? "default" : "outline"}
              aria-pressed={status === "open"}
              onClick={() => setStatus("open")}
            >
              {isAr ? "مفتوحة" : "Open"}
            </Button>
            <Button
              size="sm"
              variant={status === "completed" ? "default" : "outline"}
              aria-pressed={status === "completed"}
              onClick={() => {
                setStatus("completed");
                setDue("all");
              }}
            >
              {isAr ? "مكتملة" : "Completed"}
            </Button>
            <Button
              size="sm"
              variant={status === "dismissed" ? "default" : "outline"}
              aria-pressed={status === "dismissed"}
              onClick={() => {
                setStatus("dismissed");
                setDue("all");
              }}
            >
              {isAr ? "مستبعدة" : "Dismissed"}
            </Button>
            {status === "open" ? (
              <>
                {(["all", "overdue", "upcoming"] as const).map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={due === value ? "secondary" : "ghost"}
                    aria-pressed={due === value}
                    onClick={() => setDue(value)}
                  >
                    {isAr ? DUE_FILTER_LABELS[value].ar : DUE_FILTER_LABELS[value].en}
                  </Button>
                ))}
              </>
            ) : null}
          </div>
        </CardHeader>
        <CardContent
          aria-busy={query.isPlaceholderData}
          className={query.isPlaceholderData ? "opacity-60 transition-opacity" : undefined}
        >
          {status === "open" && manageable && items.length > 0 ? (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 p-3">
              <span className="text-sm text-muted-foreground">
                {selectedIds.size === 0
                  ? isAr
                    ? `حدّد حتى ${MAX_DISMISS_SELECTION} تذكيرًا غير صالح لاستبعادها بأمان.`
                    : `Select up to ${MAX_DISMISS_SELECTION} invalid reminders to dismiss them safely.`
                  : isAr
                    ? `تم تحديد ${selectedIds.size}`
                    : `${selectedIds.size} reminder${selectedIds.size === 1 ? "" : "s"} selected`}
              </span>
              <Button
                size="sm"
                variant="destructive"
                disabled={selectedIds.size === 0}
                onClick={() => setShowDismiss(true)}
              >
                <Trash2 className="me-2 h-4 w-4" />
                {isAr ? "استبعاد المحدد" : "Dismiss selected"}
              </Button>
            </div>
          ) : null}
          {items.length === 0 ? (
            <EmptyState
              icon={
                status === "open"
                  ? BellRing
                  : status === "completed"
                    ? CheckCircle2
                    : Trash2
              }
              title={
                status === "open"
                  ? isAr ? "لا توجد تذكيرات في هذا العرض" : "No reminders in this view"
                  : status === "completed"
                    ? isAr ? "لا توجد تذكيرات مكتملة" : "No completed reminders"
                    : isAr ? "لا توجد تذكيرات مستبعدة" : "No dismissed reminders"
              }
              description={
                status === "open"
                  ? isAr
                    ? "جرّب فلتر استحقاق آخر، أو أضف تذكيرًا من سجل المريض."
                    : "Try another due-date filter, or add a reminder from a patient record."
                  : status === "completed"
                    ? isAr
                      ? "ستبقى تذكيرات الرعاية المكتملة متاحة هنا للمراجعة."
                      : "Completed care reminders will remain available here for review."
                    : isAr
                      ? "تبقى التذكيرات غير الصالحة المستبعدة من القائمة النشطة متاحة هنا للتدقيق والاستعادة."
                      : "Invalid reminders dismissed from the active queue will remain available here for audit and restoration."
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[800px] text-sm">
                <thead>
                  <tr className="border-b border-border text-start text-muted-foreground">
                    {status === "open" && manageable ? (
                      <th className="w-10 py-3 pe-3 font-medium">
                        <input
                          type="checkbox"
                          aria-label={isAr ? "تحديد كل التذكيرات" : "Select all reminders"}
                          checked={
                            items.length > 0 &&
                            selectedIds.size ===
                              Math.min(items.length, MAX_DISMISS_SELECTION)
                          }
                          onChange={(event) =>
                            setSelectedIds(
                              event.target.checked
                                ? new Set(
                                    items
                                      .slice(0, MAX_DISMISS_SELECTION)
                                      .map((item) => item.id),
                                  )
                                : new Set(),
                            )
                          }
                          className="h-4 w-4 rounded border-border"
                        />
                      </th>
                    ) : null}
                    <th className="py-3 pe-4 font-medium">{isAr ? "الاستحقاق" : "Due"}</th>
                    <th className="py-3 pe-4 font-medium">{isAr ? "المريض / العميل" : "Patient / client"}</th>
                    <th className="py-3 pe-4 font-medium">{isAr ? "التذكير" : "Reminder"}</th>
                    <th className="py-3 pe-4 font-medium">{isAr ? "المصدر" : "Source"}</th>
                    <th className="py-3 text-end font-medium">{isAr ? "إجراء" : "Action"}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const overdue =
                      item.status === "open" && item.dueDate <= today;
                    return (
                      <tr
                        key={item.id}
                        className="border-b border-border align-top last:border-0"
                      >
                        {status === "open" && manageable ? (
                          <td className="py-4 pe-3">
                            <input
                              type="checkbox"
                              aria-label={
                                isAr
                                  ? `تحديد ${item.title} للمريض ${item.patientName}`
                                  : `Select ${item.title} for ${item.patientName}`
                              }
                              checked={selectedIds.has(item.id)}
                              disabled={
                                !selectedIds.has(item.id) &&
                                selectedIds.size >= MAX_DISMISS_SELECTION
                              }
                              onChange={(event) => {
                                const next = new Set(selectedIds);
                                if (event.target.checked) next.add(item.id);
                                else next.delete(item.id);
                                setSelectedIds(next);
                              }}
                              className="h-4 w-4 rounded border-border"
                            />
                          </td>
                        ) : null}
                        <td className="py-4 pe-4">
                          <span
                            className={
                              overdue
                                ? "font-medium text-destructive"
                                : "font-medium"
                            }
                          >
                            {displayDate(item.dueDate, locale)}
                          </span>
                          {overdue ? (
                            <p className="mt-1 text-xs text-destructive">
                              {isAr ? "مستحق أو متأخر" : "Due or overdue"}
                            </p>
                          ) : null}
                        </td>
                        <td className="py-4 pe-4">
                          <Link
                            href={`/patients/${item.patientId}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {item.patientName}
                          </Link>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {item.clientName}
                          </p>
                          {item.patientStatus !== "active" ? (
                            <Badge
                              variant="outline"
                              className="mt-2 capitalize"
                            >
                              {(t.patients.statusLabels as
                                | Record<string, string>
                                | undefined)?.[item.patientStatus] ??
                                item.patientStatus}
                            </Badge>
                          ) : null}
                        </td>
                        <td className="py-4 pe-4">
                          <p className="font-medium">{item.title}</p>
                          {item.notes ? (
                            <p className="mt-1 max-w-xl whitespace-pre-wrap text-xs text-muted-foreground">
                              {item.notes}
                            </p>
                          ) : null}
                          {item.status === "dismissed" &&
                          item.dismissalReason ? (
                            <div className="mt-2 rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
                              <span className="font-medium text-foreground">
                                {isAr ? "مستبعد:" : "Dismissed:"}
                              </span>{" "}
                              {item.dismissalReason}
                              <span className="mt-1 block">
                                {item.dismissedByName ?? (isAr ? "موظف غير معروف" : "Unknown staff member")}
                                {item.dismissedAt
                                  ? ` • ${formatDateTime(item.dismissedAt, locale)}`
                                  : ""}
                              </span>
                            </div>
                          ) : null}
                        </td>
                        <td className="py-4 pe-4">
                          <Badge
                            variant={item.imported ? "secondary" : "outline"}
                          >
                            {item.imported ? (isAr ? "مستورد" : "Imported") : "OpenVPM"}
                          </Badge>
                        </td>
                        <td className="py-4 text-end">
                          {manageable ? (
                            <div className="flex flex-col items-end gap-2">
                              {item.status === "dismissed" ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={dismiss.isPending}
                                  onClick={() =>
                                    dismiss.mutate({
                                      dismissed: false,
                                      items: [
                                        {
                                          id: item.id,
                                          expectedUpdatedAt:
                                            item.updatedAt.toISOString(),
                                        },
                                      ],
                                    })
                                  }
                                >
                                  <RotateCcw className="me-2 h-4 w-4" />
                                  {isAr ? "استعادة" : "Restore"}
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant={
                                    item.status === "open"
                                      ? "default"
                                      : "outline"
                                  }
                                  disabled={update.isPending}
                                  onClick={() =>
                                    update.mutate({
                                      id: item.id,
                                      completed: item.status === "open",
                                      expectedUpdatedAt:
                                        item.updatedAt.toISOString(),
                                    })
                                  }
                                >
                                  {item.status === "open"
                                    ? isAr ? "إكمال" : "Complete"
                                    : isAr ? "إعادة فتح" : "Reopen"}
                                </Button>
                              )}
                              {item.status === "open" &&
                              item.patientStatus === "active" ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openOutreach(item)}
                                >
                                  <Send className="me-2 h-4 w-4" />
                                  {isAr ? "التواصل مع العميل" : "Contact client"}
                                </Button>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {isAr ? "للعرض فقط" : "Read only"}
                            </span>
                          )}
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

function Metric({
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
      <CardContent className="flex items-center gap-3 pt-6">
        <div className="rounded-lg bg-primary/10 p-2 text-primary">
          <Icon className="h-4 w-4" />
        </div>
        <div>
          <p className="text-2xl font-semibold">{value}</p>
          <p className="text-xs text-muted-foreground">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}

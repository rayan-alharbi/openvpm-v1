"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  AlertCircle,
  ArrowLeft,
  FilePenLine,
  Loader2,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/empty-state";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  CLINICAL_CORRECTION_REASON_MAX_LENGTH,
  isClinicalCorrectionReasonValid,
} from "@/lib/records/clinical-correction-policy";
import {
  hasSoapContent,
  SOAP_SECTION_MAX_LENGTH,
} from "@/lib/records/soap-content";
import { hasUnresolvedSoapTemplatePrompts } from "@/lib/records/soap-templates";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";

const SoapNoteEditor = dynamic(
  () =>
    import("@/components/SoapNoteEditor").then((mod) => mod.SoapNoteEditor),
  { ssr: false },
);

type Sections = {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
};

function canReplaceSoap(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian";
}

function fingerprint(reason: string, sections: Sections): string {
  return JSON.stringify({ reason, ...sections });
}

export default function ReplaceSoapNotePage() {
  const params = useParams<{ patientId: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { data: session, status } = useSession();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const allowed = canReplaceSoap(session?.user?.role);
  const sourceNoteId = searchParams.get("sourceNoteId") ?? "";
  const returnTarget = searchParams.get("return");
  const returnPath =
    returnTarget === "records"
      ? `/records?patientId=${encodeURIComponent(params.patientId)}&tab=soap`
      : `/patients/${encodeURIComponent(params.patientId)}`;

  const patient = trpc.patients.getById.useQuery(
    { id: params.patientId },
    { enabled: allowed && Boolean(params.patientId) },
  );
  const notes = trpc.records.listSoapNotes.useQuery(
    { patientId: params.patientId },
    { enabled: allowed && Boolean(params.patientId) && Boolean(sourceNoteId) },
  );
  const source = notes.data?.find((note) => note.id === sourceNoteId) ?? null;

  const [sections, setSections] = useState<Sections>({
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
  });
  const [reason, setReason] = useState("");
  const [initialized, setInitialized] = useState(false);
  const [confirmFinalizeOpen, setConfirmFinalizeOpen] = useState(false);
  const [pendingLeaveDestination, setPendingLeaveDestination] = useState<string | null>(null);
  const initialFingerprint = useRef("");
  const operationId = useRef<string | null>(null);

  useEffect(() => {
    if (!source || initialized) return;
    const nextSections = {
      subjective: source.subjective ?? "",
      objective: source.objective ?? "",
      assessment: source.assessment ?? "",
      plan: source.plan ?? "",
    };
    const nextReason = source.correctionReason ?? "";
    setSections(nextSections);
    setReason(nextReason);
    initialFingerprint.current = fingerprint(nextReason, nextSections);
    setInitialized(true);
  }, [initialized, source]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (
        !initialized ||
        fingerprint(reason, sections) === initialFingerprint.current
      ) {
        return;
      }
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [initialized, reason, sections]);

  useEffect(() => {
    const guardLinkNavigation = (event: MouseEvent) => {
      if (
        !initialized ||
        fingerprint(reason, sections) === initialFingerprint.current ||
        !(event.target instanceof Element)
      ) {
        return;
      }
      const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      event.preventDefault();
      event.stopPropagation();
      setPendingLeaveDestination(href);
    };
    document.addEventListener("click", guardLinkNavigation, true);
    return () => document.removeEventListener("click", guardLinkNavigation, true);
  }, [initialized, reason, sections]);

  const replace = trpc.records.replaceSoapNote.useMutation({
    onSuccess: async (replacement) => {
      initialFingerprint.current = fingerprint(reason, sections);
      toast.success(
        isAr
          ? "اعتُمدت ملاحظة SOAP البديلة؛ والأصل محفوظ في السجل"
          : "Replacement SOAP finalized; original retained in history",
        {
          description: isAr
            ? "راجع ملخص الخروج الموقّع بشكل منفصل إذا تغيّرت التعليمات الموجهة للمالك."
            : "Review the signed discharge separately if owner-facing instructions changed.",
        },
      );
      router.push(`${returnPath}#soap-note-${replacement.id}`);
    },
    onError: (error) => toast.error(error.message),
  });

  const hasContent = hasSoapContent(sections);
  const unresolvedPrompts = hasUnresolvedSoapTemplatePrompts(sections);
  const valid =
    hasContent &&
    !unresolvedPrompts &&
    isClinicalCorrectionReasonValid(reason) &&
    Object.values(sections).every(
      (value) => value.length <= SOAP_SECTION_MAX_LENGTH,
    );
  const leaveEditor = () => {
    if (
      initialized &&
      fingerprint(reason, sections) !== initialFingerprint.current
    ) {
      setPendingLeaveDestination(returnPath);
      return;
    }
    router.push(returnPath);
  };

  if (status === "loading") {
    return (
      <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{" "}
        {isAr ? "جارٍ التحقق من الصلاحية..." : "Checking access..."}
      </div>
    );
  }
  if (!allowed) {
    return (
      <EmptyState
        icon={ShieldAlert}
        title={isAr ? "الوصول مرفوض" : "Access denied"}
        description={
          isAr
            ? "يمكن للأطباء البيطريين والمسؤولين فقط استبدال توثيق SOAP المعتمد."
            : "Only veterinarians and administrators can replace finalized SOAP documentation."
        }
        action={{
          label: isAr ? "العودة إلى الملف" : "Back to chart",
          onClick: () => router.push(returnPath),
        }}
      />
    );
  }
  if (!sourceNoteId) {
    return (
      <EmptyState
        icon={AlertCircle}
        title={isAr ? "اختر ملاحظة SOAP" : "Choose a SOAP note"}
        description={
          isAr
            ? "افتح الملاحظة المعتمدة من ملف المريض واختر \"استبدال ملاحظة SOAP المعتمدة\"."
            : "Open the finalized note from the patient chart and choose Replace finalized SOAP."
        }
        action={{
          label: isAr ? "العودة إلى الملف" : "Back to chart",
          onClick: () => router.push(returnPath),
        }}
      />
    );
  }
  if (patient.isLoading || notes.isLoading || !initialized) {
    if (patient.error || notes.error || (!notes.isLoading && !source)) {
      return (
        <EmptyState
          icon={AlertCircle}
          title={isAr ? "تعذّر تحميل ملاحظة SOAP المصدر" : "Unable to load the source SOAP"}
          description={
            patient.error?.message ??
            notes.error?.message ??
            (isAr
              ? "الملاحظة المعتمدة المصدر غير متاحة في ملف هذا المريض."
              : "The finalized source note is unavailable in this patient chart.")
          }
          action={{
            label: isAr ? "العودة إلى الملف" : "Back to chart",
            onClick: () => router.push(returnPath),
          }}
        />
      );
    }
    return (
      <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{" "}
        {isAr ? "جارٍ تحميل ملاحظة SOAP الموقّعة..." : "Loading signed SOAP..."}
      </div>
    );
  }
  if (!source || source.status !== "finalized") {
    return (
      <EmptyState
        icon={AlertCircle}
        title={isAr ? "يلزم مصدر معتمد" : "Finalized source required"}
        description={
          isAr
            ? "يمكن استبدال ملاحظات SOAP المعتمدة فقط."
            : "Only finalized SOAP notes can be replaced."
        }
        action={{
          label: isAr ? "العودة إلى الملف" : "Back to chart",
          onClick: () => router.push(returnPath),
        }}
      />
    );
  }
  if (source.replacementSoapNoteId) {
    return (
      <EmptyState
        icon={FilePenLine}
        title={isAr ? "البديل معتمد مسبقًا" : "Replacement already finalized"}
        description={
          isAr
            ? "لهذا المصدر بديل موقّع بالفعل. افتح الملاحظة الحالية من الملف."
            : "This source already has a signed replacement. Open the current note from the chart."
        }
        action={{
          label: isAr ? "عرض الملف" : "View chart",
          onClick: () => router.push(returnPath),
        }}
      />
    );
  }

  // A failed finalize keeps its operation id for a safe retry of the same
  // payload; any edit changes the payload, so it needs a fresh id.
  const updateSection = (key: keyof Sections, value: string) => {
    operationId.current = null;
    setSections((current) => ({ ...current, [key]: value }));
  };
  const sectionLabels: Record<keyof Sections, string> = {
    subjective: isAr ? "الشكوى والتاريخ (S)" : "Subjective",
    objective: isAr ? "الفحص السريري (O)" : "Objective",
    assessment: isAr ? "التقييم والتشخيص (A)" : "Assessment",
    plan: isAr ? "الخطة العلاجية (P)" : "Plan",
  };
  const backToChartLabel = isAr ? "العودة إلى الملف" : "Back to chart";

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Button variant="ghost" size="sm" onClick={leaveEditor}>
        <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" aria-hidden="true" />{" "}
        {backToChartLabel}
      </Button>

      <div>
        <h1 className="font-heading text-2xl font-semibold">
          {isAr ? "استبدال ملاحظة SOAP المعتمدة" : "Replace finalized SOAP"}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {isAr ? "المريض:" : "Patient:"}{" "}
          {patient.data?.name ?? (isAr ? "مريض غير معروف" : "Unknown patient")}
        </p>
      </div>

      <div role="alert" className="rounded-lg border border-amber-400/60 bg-amber-50 p-4 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100">
        <p className="font-semibold">
          {isAr
            ? "ينشئ هذا سجلًا سريريًا موقّعًا جديدًا."
            : "This creates a new signed clinical record."}
        </p>
        <p className="mt-1">
          {isAr
            ? "يبقى الأصل ظاهرًا بشكل دائم على أنه أُدخل بالخطأ، ويصبح البديل ملاحظة SOAP الحالية فورًا. لا تُعاد فتح أو كتابة الزيارة المكتملة أو الفاتورة أو الدفعة أو ملخص الخروج أو التسليمات الموقّعة."
            : "The original remains permanently visible as entered in error. The replacement becomes the current SOAP immediately. A completed visit, invoice, payment, discharge, and signed handoffs are not reopened or rewritten."}
        </p>
        <p className="mt-2 font-medium">
          {isAr
            ? "هذه الصفحة ليست مسودة محفوظة تلقائيًا. أكمل عملك أو انسخه قبل المغادرة."
            : "This page is not an autosaved draft. Finish or copy your work before leaving."}
        </p>
      </div>

      <div className="rounded-lg border border-border bg-card p-5">
        <label htmlFor="soap-correction-reason" className="text-sm font-semibold">
          {isAr ? "سبب التصحيح الدائم" : "Permanent correction reason"}
        </label>
        <Textarea
          id="soap-correction-reason"
          className="mt-2 bg-background"
          rows={4}
          maxLength={CLINICAL_CORRECTION_REASON_MAX_LENGTH}
          value={reason}
          disabled={Boolean(source.correctionId)}
          placeholder={
            isAr
              ? "مطلوب. وضّح لماذا الملاحظة الموقّعة الأصلية غير صحيحة."
              : "Required. Explain why the original signed note is incorrect."
          }
          onChange={(event) => {
            operationId.current = null;
            setReason(event.currentTarget.value);
          }}
        />
        {source.correctionId ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {isAr
              ? "هذا السبب أصبح جزءًا دائمًا من تاريخ الملف ولا يمكن تغييره."
              : "This reason is already permanent chart history and cannot be changed."}
          </p>
        ) : null}
      </div>

      {(["subjective", "objective", "assessment", "plan"] as const).map((key) => (
        <section key={key}>
          <h2 className="mb-2 text-sm font-semibold">{sectionLabels[key]}</h2>
          <SoapNoteEditor
            value={sections[key]}
            onChange={(value) => updateSection(key, value)}
            placeholder={
              isAr
                ? `أدخل التوثيق المصحّح لقسم ${sectionLabels[key]}...`
                : `Enter corrected ${key} documentation...`
            }
          />
        </section>
      ))}

      {unresolvedPrompts ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {isAr
            ? "استبدل أو احذف كل موجّه قالب بين أقواس قبل الاعتماد."
            : "Replace or delete every bracketed template prompt before finalizing."}
        </p>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-5">
        <Button variant="outline" disabled={replace.isPending} onClick={leaveEditor}>
          {isAr ? "إلغاء" : "Cancel"}
        </Button>
        <Button
          disabled={!valid || replace.isPending}
          onClick={() => setConfirmFinalizeOpen(true)}
        >
          {replace.isPending ? (
            <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <FilePenLine className="me-2 h-4 w-4" aria-hidden="true" />
          )}
          {replace.isPending
            ? isAr ? "جارٍ الاعتماد..." : "Finalizing..."
            : isAr ? "اعتماد البديل" : "Finalize replacement"}
        </Button>
      </div>

      <ActionConfirmationDialog
        open={confirmFinalizeOpen}
        title={isAr ? "اعتماد ملاحظة SOAP البديلة" : "Finalize replacement SOAP note"}
        description={
          isAr
            ? "هل تريد اعتماد ملاحظة SOAP البديلة الآن؟ لا يمكن تعديلها بعد التوقيع؛ أي توضيح لاحق يتطلب ملحقًا باسم كاتبه."
            : "Finalize this replacement SOAP now? It cannot be edited after signing; later clarification requires an attributed addendum."
        }
        confirmLabel={isAr ? "اعتماد البديل" : "Finalize replacement"}
        isPending={replace.isPending}
        onCancel={() => setConfirmFinalizeOpen(false)}
        onConfirm={() => {
          setConfirmFinalizeOpen(false);
          operationId.current ??= crypto.randomUUID();
          replace.mutate({
            patientId: params.patientId,
            sourceNoteId: source.id,
            operationId: operationId.current,
            reason: reason.trim(),
            ...sections,
          });
        }}
      />

      <ActionConfirmationDialog
        open={Boolean(pendingLeaveDestination)}
        title={isAr ? "تجاهل تغييرات ملاحظة SOAP البديلة" : "Discard replacement SOAP changes"}
        description={
          isAr
            ? "هل تريد تجاهل تغييرات ملاحظة SOAP البديلة في هذه الصفحة؟ لا تحفظ هذه الصفحة المسودات تلقائيًا."
            : "Discard the replacement SOAP changes on this page? This page does not autosave drafts."
        }
        confirmLabel={isAr ? "تجاهل التغييرات" : "Discard changes"}
        confirmVariant="destructive"
        onCancel={() => setPendingLeaveDestination(null)}
        onConfirm={() => {
          const dest = pendingLeaveDestination ?? returnPath;
          initialFingerprint.current = fingerprint(reason, sections);
          setPendingLeaveDestination(null);
          router.push(dest);
        }}
      />
    </div>
  );
}

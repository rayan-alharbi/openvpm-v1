"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { formatClinicalDateTime } from "@/lib/records/clinical-dates";
import { useOnlineStatus } from "@/lib/use-online-status";
import { useOfflineNoteDraft } from "@/lib/records/use-offline-note-draft";
import type { NoteDraftScope } from "@/lib/records/offline-note-draft";
import { OfflineNoteDraftControls } from "./offline-note-draft-controls";
import {
  PATIENT_NOTE_LABELS,
  PATIENT_NOTE_MAX_LENGTH,
  PATIENT_NOTE_TYPES,
} from "@/lib/records/patient-note-policy";
import { formatNumber, useTranslation } from "@/lib/i18n";

const PATIENT_NOTE_LABELS_AR: Record<keyof typeof PATIENT_NOTE_LABELS, string> = {
  general: "ملاحظة عامة",
  follow_up: "متابعة",
  phone_call: "مكالمة هاتفية",
};

export function PatientNotes({
  patientId,
  timeZone,
  canWrite,
  draftScope = null,
}: {
  patientId: string;
  timeZone: string | null;
  canWrite: boolean;
  draftScope?: NoteDraftScope | null;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const noteLabels = isAr ? PATIENT_NOTE_LABELS_AR : PATIENT_NOTE_LABELS;
  const recovery = useOfflineNoteDraft(canWrite ? draftScope : null);
  const { content, noteType, operationId } = recovery.draft;
  const isOnline = useOnlineStatus();
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const utils = trpc.useUtils();
  const notes = trpc.patientNotes.list.useInfiniteQuery(
    { patientId },
    { getNextPageParam: (page) => page.nextCursor },
  );
  // Do not leave a paused mutation holding the editor or replay it silently.
  // Browser connectivity is only a hint; server failures still preserve the draft.
  const create = trpc.patientNotes.create.useMutation({
    networkMode: "always",
    retry: false,
  });
  useUnsavedChangesGuard(
    Boolean(content) || saving,
    isAr
      ? "لم تُحفظ هذه الملاحظة في الملف الطبي. هل تريد مغادرة هذه الصفحة؟"
      : "This note has not been saved to the chart. Leave this page?",
  );
  const tooLong = content.trim().length > PATIENT_NOTE_MAX_LENGTH;
  const editorLocked =
    saving ||
    Boolean(operationId) ||
    recovery.busy ||
    recovery.mode === "locked" ||
    recovery.mode === "loading";

  async function save() {
    const text = content.trim();
    if (
      !text ||
      tooLong ||
      savingRef.current ||
      !isOnline ||
      !canWrite ||
      recovery.mode === "locked" ||
      recovery.mode === "loading"
    )
      return;
    savingRef.current = true;
    setSaving(true);
    try {
      const pending = await recovery.beginSave();
      await create.mutateAsync({
        patientId,
        ...pending,
      });
      await recovery.acknowledgeSave();
      toast.success(isAr ? "تم حفظ ملاحظة الملف" : "Chart note saved");
      await Promise.all([
        notes.refetch(),
        utils.records.searchPatientHistory.invalidate({ patientId }),
      ]);
    } catch {
      /* Mutation error is shown next to the preserved draft. */
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <section
      id="patient-notes"
      className="mt-6 space-y-4 rounded-lg border border-border bg-card p-4"
      aria-labelledby="patient-notes-heading"
    >
      <div>
        <h3 id="patient-notes-heading" className="font-heading font-semibold">
          {isAr ? "ملاحظات الملف" : "Chart notes"}
        </h3>
        <p className="text-sm text-muted-foreground">
          {isAr
            ? "التحديثات العامة والمكالمات الهاتفية والمتابعات. لا يلزم وجود موعد."
            : "General updates, phone calls and follow-ups. No appointment needed."}
        </p>
      </div>
      {canWrite ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
          className="space-y-3"
        >
          <OfflineNoteDraftControls
            recovery={recovery}
            disabled={saving || Boolean(operationId)}
          />
          {!isOnline ? (
            <p role="status" className="text-sm text-muted-foreground">
              {isAr
                ? "أنت غير متصل بالإنترنت. واصل الكتابة هنا، ثم احفظ في الملف الطبي عند عودة الاتصال."
                : "You are offline. Keep writing here, then save to the chart when your connection returns."}
            </p>
          ) : null}
          <label className="block text-sm font-medium">
            {isAr ? "نوع الملاحظة" : "Note type"}
            <select
              value={noteType}
              onChange={(event) =>
                recovery.update({
                  noteType: event.target.value as typeof noteType,
                })
              }
              disabled={editorLocked}
              className="mt-1 block h-10 rounded-md border border-input bg-background px-3"
            >
              {PATIENT_NOTE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {noteLabels[type]}
                </option>
              ))}
            </select>
          </label>
          <label
            className="block text-sm font-medium"
            htmlFor="patient-note-content"
          >
            {isAr ? "ملاحظة الملف" : "Chart note"}
          </label>
          <textarea
            id="patient-note-content"
            value={content}
            onChange={(event) =>
              recovery.update({ content: event.target.value })
            }
            readOnly={editorLocked}
            rows={6}
            placeholder={
              isAr
                ? "اكتب الملاحظة أو الصقها هنا..."
                : "Type or paste the note here..."
            }
            className="block w-full rounded-md border border-input bg-background p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-describedby="patient-note-help"
          />
          <p id="patient-note-help" className="text-xs text-muted-foreground">
            {isAr
              ? "تُحفظ باسمك والتاريخ الحالي. تبقى الملاحظات المحفوظة في الملف الطبي؛ استخدم ملاحظة جديدة للتصحيح. تبقى ملاحظات SOAP الخاصة بالزيارات في السجلات الطبية."
              : "Saved with your name and the current date. Saved notes stay in the chart; use a new note for a correction. Visit SOAP notes remain in Medical Records."}
          </p>
          {tooLong ? (
            <p role="alert" className="text-sm text-destructive">
              {isAr
                ? `تتجاوز الملاحظة ${formatNumber(PATIENT_NOTE_MAX_LENGTH, locale)} حرف. اختصرها قبل الحفظ؛ تم الاحتفاظ بنصك.`
                : `The note exceeds ${formatNumber(PATIENT_NOTE_MAX_LENGTH, locale)} characters. Shorten it before saving; your text has been kept.`}
            </p>
          ) : null}
          {create.error ? (
            <p role="alert" className="text-sm text-destructive">
              {create.error.message}{" "}
              {isAr
                ? "تم الاحتفاظ بملاحظتك. يمكنك إعادة محاولة الحفظ."
                : "Your note has been kept. You can retry saving."}
            </p>
          ) : null}
          {operationId && !saving ? (
            <p role="status" className="text-sm text-muted-foreground">
              {isAr
                ? "لم يتأكد الحفظ بعد. أعد محاولة حفظ الملاحظة نفسها قبل إجراء أي تغييرات؛ فقد تكون محاولة سابقة وصلت إلى الملف الطبي."
                : "Save not yet confirmed. Retry this same note before making changes; a previous attempt may already have reached the chart."}
            </p>
          ) : null}
          <Button
            type="submit"
            disabled={
              !content.trim() ||
              tooLong ||
              saving ||
              !isOnline ||
              recovery.busy ||
              recovery.mode === "locked" ||
              recovery.mode === "loading"
            }
          >
            {saving
              ? isAr
                ? "جارٍ حفظ الملاحظة..."
                : "Saving note..."
              : operationId
                ? isAr
                  ? "إعادة محاولة حفظ ملاحظة الملف"
                  : "Retry chart note save"
                : isAr
                  ? "حفظ ملاحظة الملف"
                  : "Save chart note"}
          </Button>
        </form>
      ) : null}
      {notes.isLoading ? (
        <p className="text-sm text-muted-foreground">
          {isAr ? "جارٍ تحميل ملاحظات الملف..." : "Loading chart notes..."}
        </p>
      ) : notes.error ? (
        <div role="alert">
          <p className="text-sm text-destructive">
            {isAr
              ? "تعذّر تحميل ملاحظات الملف."
              : "Unable to load chart notes."}{" "}
            {notes.error.message}
          </p>
          <Button variant="outline" onClick={() => void notes.refetch()}>
            {isAr ? "إعادة محاولة تحميل الملاحظات" : "Retry loading notes"}
          </Button>
        </div>
      ) : !notes.data?.pages[0]?.items.length ? (
        <p className="text-sm text-muted-foreground">
          {isAr ? "لا توجد ملاحظات في الملف حتى الآن." : "No chart notes yet."}
        </p>
      ) : (
        notes.data.pages
          .flatMap((page) => page.items)
          .map((note) => (
            <article
              key={note.id}
              className="space-y-2 border-t border-border pt-4"
            >
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <strong>{noteLabels[note.noteType]}</strong>
                <span className="text-muted-foreground">
                  {note.authorName ?? (isAr ? "كاتب غير معروف" : "Unknown author")} ·{" "}
                  {formatClinicalDateTime(
                    note.createdAt,
                    timeZone,
                    undefined,
                    locale,
                  )}
                </span>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm">
                {note.content}
              </p>
            </article>
          ))
      )}
      {notes.hasNextPage ? (
        <Button
          variant="outline"
          disabled={notes.isFetchingNextPage}
          onClick={() => void notes.fetchNextPage()}
        >
          {notes.isFetchingNextPage
            ? isAr
              ? "جارٍ التحميل..."
              : "Loading..."
            : isAr
              ? "تحميل الملاحظات الأقدم"
              : "Load older notes"}
        </Button>
      ) : null}
    </section>
  );
}

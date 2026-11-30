"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Check,
  ChevronDown,
  FileSpreadsheet,
  Loader2,
  PlugZap,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  isOnboardingImportModeLocked,
  isOnboardingMigrationSourceLocked,
  lastCommittedImportIndex,
  nextOnboardingImportMode,
  onboardingImportChangeCount,
  summarizeOnboardingImports,
  type OnboardingImportCommit,
  type OnboardingImportCommits,
  type OnboardingImportSelections,
  type OnboardingImportSummary,
} from "@/lib/import/onboarding-workflow";
import {
  IMPORT_CSV_MAX_BYTES,
  isImportCsvSizeValid,
} from "@/lib/import/policy";
import {
  isValidMigrationSource,
  MIGRATION_SOURCES,
  MIGRATION_STEPS,
  migrationSourceExportHint,
  migrationSourceName,
  type MigrationImportMode,
} from "@/lib/import/sources";
import { getOnboardingIntentOption } from "@/lib/onboarding/intent";
import { trpc } from "@/lib/trpc";
import { formatNumber, useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { StepProps } from "../journey-types";
import { MigrationHelpRequest } from "../migration-help-request";

type Choice = "import" | "api" | "keep";
type CsvPreview = {
  previewToken: string;
  total: number;
  willInsert: number;
  willReconcile?: number;
  duplicates?: number;
  unmatchedClient?: number;
  unmatchedPatient?: number;
  errors: string[];
};
type CsvPreviews = Partial<Record<MigrationImportMode, CsvPreview>>;
type CsvMeta = { hasContent: boolean; sizeValid: boolean };
type ImportResponse = {
  dryRun?: boolean;
  previewToken?: string;
  total?: number;
  willInsert?: number;
  willReconcile?: number;
  duplicates?: number;
  unmatchedClient?: number;
  unmatchedPatient?: number;
  imported?: number;
  reconciled?: number;
  alreadyCommitted?: boolean;
  errors: string[];
};

const IMPORT_CSV_SIZE_MESSAGE = "CSV imports must be 5 MB or less.";
const IMPORT_CSV_SIZE_MESSAGE_AR = "يجب ألا يتجاوز حجم ملف CSV للاستيراد 5 ميغابايت.";

/** Arabic names for the shared migration stages, keyed by mode. */
const MIGRATION_STEP_LABELS_AR: Record<
  MigrationImportMode,
  { label: string; shortLabel: string; unmatchedLabel?: string }
> = {
  clients: { label: "العملاء (أصحاب الحيوانات)", shortLabel: "العملاء" },
  patients: {
    label: "المرضى (الحيوانات)",
    shortLabel: "الحيوانات",
    unmatchedLabel: "ملاك غير موجودين",
  },
  vaccinations: {
    label: "سجل التطعيمات",
    shortLabel: "سجل التطعيمات",
    unmatchedLabel: "حيوانات غير موجودة",
  },
  soapNotes: {
    label: "التاريخ الطبي (ملاحظات الزيارات)",
    shortLabel: "التاريخ الطبي",
    unmatchedLabel: "حيوانات غير موجودة",
  },
};

function stepLabel(mode: MigrationImportMode, isAr: boolean): string {
  return isAr
    ? MIGRATION_STEP_LABELS_AR[mode].label
    : (MIGRATION_STEPS.find((step) => step.mode === mode)?.label ?? mode);
}

function stepShortLabel(mode: MigrationImportMode, isAr: boolean): string {
  return isAr
    ? MIGRATION_STEP_LABELS_AR[mode].shortLabel
    : (MIGRATION_STEPS.find((step) => step.mode === mode)?.shortLabel ?? mode);
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

const textareaClass =
  "w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring";

const fileInputClass =
  "block w-full text-xs text-muted-foreground file:me-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-primary-foreground hover:file:bg-primary/90";

function importMap<T>(create: () => T): Record<MigrationImportMode, T> {
  return Object.fromEntries(
    MIGRATION_STEPS.map(({ mode }) => [mode, create()]),
  ) as Record<MigrationImportMode, T>;
}

function migrationModeLabels(
  modes: readonly MigrationImportMode[],
  isAr: boolean,
): string {
  return modes.map((mode) => stepLabel(mode, isAr)).join(isAr ? "، " : ", ");
}

function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.readAsText(file);
  });
}

function isPreviewConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const data = "data" in error ? error.data : null;
  return Boolean(
    data &&
    typeof data === "object" &&
    "code" in data &&
    data.code === "CONFLICT",
  );
}

function downloadIssueReport(errors: string[], fileName: string) {
  const blob = new Blob([`${errors.join("\n")}\n`], {
    type: "text/plain;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoking synchronously can cancel the download before the browser has
  // read the blob (Safari/Firefox), so release the URL on the next tick.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Step 4: choose how real data gets in. Every supplied file is processed in
 * dependency order and gets its own server preview before an explicit commit.
 */
export function BringDataStep({ register, state, setState }: StepProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const sizeMessage = isAr ? IMPORT_CSV_SIZE_MESSAGE_AR : IMPORT_CSV_SIZE_MESSAGE;
  const pathway = getOnboardingIntentOption(state.onboardingIntent);
  const utils = trpc.useUtils();
  const importClientsCsv = trpc.data.importClientsCsv.useMutation();
  const importPatientsCsv = trpc.data.importPatientsCsv.useMutation();
  const importVaccinationsCsv = trpc.data.importVaccinationsCsv.useMutation();
  const importSoapNotesCsv = trpc.data.importSoapNotesCsv.useMutation();

  const [choice, setChoice] = useState<Choice>(
    state.hasImportedData || (state.migrationCompletedModes?.length ?? 0) > 0
      ? "import"
      : "keep",
  );
  const [historyExpanded, setHistoryExpanded] = useState(
    pathway.value === "replace",
  );
  const [migrationSource, setMigrationSource] = useState<string>(() =>
    isValidMigrationSource(state.migrationSource)
      ? state.migrationSource
      : "other",
  );
  const [knownCompletedModes, setKnownCompletedModes] = useState<
    MigrationImportMode[]
  >(() =>
    MIGRATION_STEPS.flatMap(({ mode }) =>
      state.migrationCompletedModes?.includes(mode) ? [mode] : [],
    ),
  );
  const [csvByMode, setCsvByMode] = useState(() => importMap(() => ""));
  const [csvMetaByMode, setCsvMetaByMode] = useState(() =>
    importMap<CsvMeta>(() => ({ hasContent: false, sizeValid: true })),
  );
  const [fileNameByMode, setFileNameByMode] = useState(() =>
    importMap(() => ""),
  );
  const [previewByMode, setPreviewByMode] = useState<CsvPreviews>({});
  const [committedByMode, setCommittedByMode] =
    useState<OnboardingImportCommits>({});
  const [fileReadPending, setFileReadPending] = useState(() =>
    importMap(() => false),
  );
  const [importRecoveryMessage, setImportRecoveryMessage] = useState("");
  const [result, setResult] = useState<OnboardingImportSummary | null>(null);
  const importReviewVersionRef = useRef(0);
  const fileReadVersionRef = useRef(importMap(() => 0));

  const importing =
    importClientsCsv.isPending ||
    importPatientsCsv.isPending ||
    importVaccinationsCsv.isPending ||
    importSoapNotesCsv.isPending;
  const readingFiles = Object.values(fileReadPending).some(Boolean);
  const importInputsBusy = importing || readingFiles;
  const lastCommittedIndex = lastCommittedImportIndex(committedByMode);
  const migrationSourceLocked = isOnboardingMigrationSourceLocked(
    state.migrationSourceHasCommittedChanges === true,
    committedByMode,
  );

  function clearAllImportReview() {
    importReviewVersionRef.current += 1;
    setPreviewByMode({});
    setCommittedByMode({});
    setImportRecoveryMessage("");
    setResult(null);
  }

  function clearReviewFrom(mode: MigrationImportMode) {
    importReviewVersionRef.current += 1;
    const start = MIGRATION_STEPS.findIndex((step) => step.mode === mode);
    setPreviewByMode(
      (current) =>
        Object.fromEntries(
          Object.entries(current).filter(([key]) => {
            const index = MIGRATION_STEPS.findIndex(
              (step) => step.mode === key,
            );
            return index < start;
          }),
        ) as CsvPreviews,
    );
    setCommittedByMode(
      (current) =>
        Object.fromEntries(
          Object.entries(current).filter(([key]) => {
            const index = MIGRATION_STEPS.findIndex(
              (step) => step.mode === key,
            );
            return index < start;
          }),
        ) as OnboardingImportCommits,
    );
    setImportRecoveryMessage("");
    setResult(null);
  }

  function updateCsv(mode: MigrationImportMode, value: string) {
    fileReadVersionRef.current[mode] += 1;
    setFileReadPending((current) => ({ ...current, [mode]: false }));
    setCsvByMode((current) => ({ ...current, [mode]: value }));
    setCsvMetaByMode((current) => ({
      ...current,
      [mode]: {
        hasContent: value.trim().length > 0,
        sizeValid: isImportCsvSizeValid(value),
      },
    }));
    setFileNameByMode((current) => ({ ...current, [mode]: "" }));
    clearReviewFrom(mode);
  }

  function invalidatePendingFileReads() {
    for (const { mode } of MIGRATION_STEPS) {
      fileReadVersionRef.current[mode] += 1;
    }
    setFileReadPending(importMap(() => false));
  }

  async function onPickFile(
    event: React.ChangeEvent<HTMLInputElement>,
    mode: MigrationImportMode,
  ) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    // Let a clinic select the same path again after fixing the file externally.
    input.value = "";
    clearReviewFrom(mode);
    setFileReadPending((current) => ({ ...current, [mode]: true }));
    const readVersion = ++fileReadVersionRef.current[mode];

    function finishFileRead() {
      setFileReadPending((current) => ({ ...current, [mode]: false }));
    }

    function clearPickedFile() {
      setCsvByMode((current) => ({ ...current, [mode]: "" }));
      setCsvMetaByMode((current) => ({
        ...current,
        [mode]: { hasContent: false, sizeValid: true },
      }));
      setFileNameByMode((current) => ({ ...current, [mode]: "" }));
      finishFileRead();
    }

    if (file.size > IMPORT_CSV_MAX_BYTES) {
      clearPickedFile();
      toast.error(sizeMessage);
      return;
    }

    try {
      const text = await readFileText(file);
      if (fileReadVersionRef.current[mode] !== readVersion) return;
      if (!text.trim()) {
        clearPickedFile();
        toast.error(isAr ? "ملف CSV فارغ." : "CSV file is empty.");
        return;
      }
      if (!isImportCsvSizeValid(text)) {
        clearPickedFile();
        toast.error(sizeMessage);
        return;
      }
      setCsvByMode((current) => ({ ...current, [mode]: text }));
      setCsvMetaByMode((current) => ({
        ...current,
        [mode]: { hasContent: text.trim().length > 0, sizeValid: true },
      }));
      setFileNameByMode((current) => ({ ...current, [mode]: file.name }));
      finishFileRead();
    } catch {
      if (fileReadVersionRef.current[mode] !== readVersion) return;
      finishFileRead();
      toast.error(
        isAr
          ? "تعذّرت قراءة الملف. حاول مرة أخرى."
          : "Could not read that file. Try again.",
      );
    }
  }

  async function runImport(
    mode: MigrationImportMode,
    input: {
      csv: string;
      dryRun: boolean;
      source: typeof migrationSource;
      previewToken?: string;
      migrationProtocol: "reviewed-v1";
    },
  ): Promise<ImportResponse> {
    if (mode === "clients") return importClientsCsv.mutateAsync(input);
    if (mode === "patients") return importPatientsCsv.mutateAsync(input);
    if (mode === "vaccinations")
      return importVaccinationsCsv.mutateAsync(input);
    return importSoapNotesCsv.mutateAsync(input);
  }

  async function finishStage(
    mode: MigrationImportMode,
    committed: OnboardingImportCommit,
  ) {
    const completedChanges = committed.imported + committed.reconciled;
    const committedAt = new Date().toISOString();
    const nextKnownCompletedModes = MIGRATION_STEPS.flatMap(
      ({ mode: currentMode }) =>
        knownCompletedModes.includes(currentMode) || currentMode === mode
          ? [currentMode]
          : [],
    );
    setKnownCompletedModes(nextKnownCompletedModes);
    utils.settings.getOnboardingState.setData(undefined, (previous) =>
      previous
        ? {
            ...previous,
            migrationSource,
            migrationCompletedModes: nextKnownCompletedModes,
            ...(completedChanges > 0
              ? {
                  migrationHasCommittedChanges: true,
                  migrationSourceHasCommittedChanges: true,
                  migrationLastCommittedAt: committedAt,
                }
              : {}),
          }
        : previous,
    );
    void utils.settings.getOnboardingState.invalidate();
    setState({
      migrationSource,
      migrationCompletedModes: nextKnownCompletedModes,
      ...(completedChanges > 0
        ? {
            keepSampleData: false,
            hasImportedData: true,
            migrationSourceHasCommittedChanges: true,
          }
        : {}),
    });
    const nextCommitted = { ...committedByMode, [mode]: committed };
    setCommittedByMode(nextCommitted);
    setPreviewByMode((current) => ({ ...current, [mode]: undefined }));
    const selectedByMode = Object.fromEntries(
      MIGRATION_STEPS.map(({ mode }) => [mode, csvMetaByMode[mode].hasContent]),
    ) as OnboardingImportSelections;
    const nextMode = nextOnboardingImportMode(selectedByMode, nextCommitted);
    if (nextMode) {
      const currentLabel = stepLabel(mode, isAr);
      const nextLabel = stepShortLabel(nextMode, isAr);
      const changes = formatNumber(completedChanges, locale);
      setImportRecoveryMessage(
        isAr
          ? `اكتمل ${currentLabel} (${changes} تغييرات). افحص ملف ${nextLabel} بعد ذلك.`
          : `${currentLabel} complete (${changes} ${plural(completedChanges, "change", "changes")}). Check the ${nextLabel} file next.`,
      );
      return;
    }

    const summary = summarizeOnboardingImports(nextCommitted);
    setImportRecoveryMessage("");
    setResult(summary);
    const changeCount = onboardingImportChangeCount(summary);
    toast.success(
      changeCount > 0
        ? isAr
          ? `اكتمل ${formatNumber(changeCount, locale)} تغيير على سجلات العيادة`
          : `${formatNumber(changeCount, locale)} clinic record ${plural(changeCount, "change", "changes")} completed`
        : isAr
          ? "اكتملت مراجعة الاستيراد"
          : "Import review complete",
    );
  }

  const csvSizeErrors = MIGRATION_STEPS.flatMap(({ mode, label }) =>
    csvMetaByMode[mode].sizeValid
      ? []
      : [
          isAr
            ? `يجب ألا يتجاوز ملف ${stepLabel(mode, true)} 5 ميغابايت.`
            : `${label} CSV must be 5 MB or less.`,
        ],
  );
  const hasImportCsvSizeError = csvSizeErrors.length > 0;
  const selectedByMode = Object.fromEntries(
    MIGRATION_STEPS.map(({ mode }) => [mode, csvMetaByMode[mode].hasContent]),
  ) as OnboardingImportSelections;
  const hasImportCsv = Object.values(selectedByMode).some(Boolean);
  const activeMode = nextOnboardingImportMode(selectedByMode, committedByMode);
  const activeStep = activeMode
    ? MIGRATION_STEPS.find((step) => step.mode === activeMode)!
    : null;
  const activePreview = activeMode ? previewByMode[activeMode] : undefined;
  const previewChangeCount = activePreview
    ? activePreview.willInsert + (activePreview.willReconcile ?? 0)
    : 0;
  const previewReady = Object.values(previewByMode).some(Boolean);
  const activeShortLabel = activeStep
    ? stepShortLabel(activeStep.mode, isAr)
    : "";
  const continueLabel = isAr
    ? choice !== "import" || !hasImportCsv || result
      ? "متابعة"
      : !activeStep
        ? "إنهاء مراجعة الاستيراد"
        : !activePreview
          ? `افحص ملف ${activeShortLabel}`
          : previewChangeCount > 0
            ? `استورد ${formatNumber(previewChangeCount, locale)} تغيير في ${activeShortLabel}`
            : activePreview.total === 0
              ? `تخطَّ ملف ${activeShortLabel}`
              : `أكّد عدم وجود تغييرات في ${activeShortLabel}`
    : choice !== "import" || !hasImportCsv || result
      ? "Continue"
      : !activeStep
        ? "Finish import review"
        : !activePreview
          ? `Check ${activeStep.shortLabel} file`
          : previewChangeCount > 0
            ? `Import ${formatNumber(previewChangeCount, locale)} ${activeStep.shortLabel} ${previewChangeCount === 1 ? "change" : "changes"}`
            : activePreview.total === 0
              ? `Skip ${activeStep.shortLabel} file`
              : `Confirm no ${activeStep.shortLabel} changes`;

  const currentSummary = summarizeOnboardingImports(committedByMode);
  const hasImportedRows =
    choice === "import" && onboardingImportChangeCount(currentSummary) > 0;
  const hasCommittedStages = Object.keys(committedByMode).length > 0;
  useEffect(() => {
    setState({
      keepSampleData: state.keepSampleData && !hasImportedRows,
      hasPartialImport: hasCommittedStages && !result,
    });
  }, [
    hasCommittedStages,
    hasImportedRows,
    result,
    setState,
    state.keepSampleData,
  ]);

  useEffect(() => {
    register({
      continueLabel,
      continueDisabled: readingFiles,
      async onContinue() {
        if (choice !== "import") return true;
        if (!hasImportCsv) return true;
        if (result) return true;
        if (hasImportCsvSizeError) {
          toast.error(csvSizeErrors.join(" ") || sizeMessage);
          return false;
        }
        if (!activeMode || !activeStep) return true;

        const csv = csvByMode[activeMode].trim();
        const reviewVersion = importReviewVersionRef.current;
        setImportRecoveryMessage("");

        if (!activePreview) {
          try {
            const response = await runImport(activeMode, {
              csv,
              dryRun: true,
              source: migrationSource,
              migrationProtocol: "reviewed-v1",
            });
            if (importReviewVersionRef.current !== reviewVersion) return false;
            if (
              response.dryRun !== true ||
              !response.previewToken ||
              typeof response.total !== "number" ||
              typeof response.willInsert !== "number"
            ) {
              throw new Error("The import preview response was incomplete.");
            }
            setPreviewByMode((current) => ({
              ...current,
              [activeMode]: {
                previewToken: response.previewToken!,
                total: response.total!,
                willInsert: response.willInsert!,
                willReconcile: response.willReconcile,
                duplicates: response.duplicates,
                unmatchedClient: response.unmatchedClient,
                unmatchedPatient: response.unmatchedPatient,
                errors: response.errors,
              },
            }));
            toast.success(
              isAr
                ? `تم فحص ${stepLabel(activeStep.mode, true)}. راجع الخطة قبل الاستيراد.`
                : `${activeStep.label} checked. Review the plan before importing.`,
            );
          } catch (error) {
            if (importReviewVersionRef.current !== reviewVersion) return false;
            setPreviewByMode((current) => ({
              ...current,
              [activeMode]: undefined,
            }));
            setImportRecoveryMessage(
              isAr
                ? `لم يتم فحص ملف ${activeShortLabel}. تحقّق من الاتصال وحاول مرة أخرى.`
                : error instanceof Error && error.message.trim()
                  ? error.message
                  : `The ${activeStep.shortLabel} file was not checked. Check your connection and try again.`,
            );
          }
          return false;
        }

        try {
          const response = await runImport(activeMode, {
            csv,
            dryRun: false,
            source: migrationSource,
            previewToken: activePreview.previewToken,
            migrationProtocol: "reviewed-v1",
          });
          if (importReviewVersionRef.current !== reviewVersion) return false;
          if (response.dryRun === true) {
            throw new Error("The import commit response was incomplete.");
          }
          await finishStage(activeMode, {
            imported: response.imported ?? 0,
            reconciled: response.reconciled ?? 0,
            errors:
              response.alreadyCommitted && response.errors.length === 0
                ? activePreview.errors
                : response.errors,
          });
        } catch (error) {
          if (importReviewVersionRef.current !== reviewVersion) return false;
          if (isPreviewConflict(error)) {
            setPreviewByMode((current) => ({
              ...current,
              [activeMode]: undefined,
            }));
            setImportRecoveryMessage(
              isAr
                ? `لم يُستورد أي شيء من ملف ${activeShortLabel} لأن المعاينة انتهت أو تغيّرت سجلات العيادة. افحص الملف نفسه مرة أخرى. المراحل المكتملة سابقًا آمنة.`
                : `Nothing was imported from the ${activeStep.shortLabel} file because its preview expired or clinic records changed. Check the same file again. Earlier completed stages are safe.`,
            );
          } else {
            setImportRecoveryMessage(
              isAr
                ? `تعذّر تأكيد استجابة استيراد ${activeShortLabel}. أعد محاولة الاستيراد نفسه؛ فهذا آمن ولن يضيف الصفوف مرتين. المراحل المكتملة سابقًا آمنة.`
                : `We could not confirm the ${activeStep.shortLabel} import response. Retry the same import. It is safe and will not add the rows twice. Earlier completed stages are safe.`,
            );
          }
        }
        return false;
      },
    });
  }, [
    register,
    choice,
    hasImportCsv,
    result,
    hasImportCsvSizeError,
    csvSizeErrors,
    activeMode,
    activeStep,
    activePreview,
    previewChangeCount,
    csvByMode,
    csvMetaByMode,
    migrationSource,
    continueLabel,
    readingFiles,
    committedByMode,
    isAr,
    activeShortLabel,
    sizeMessage,
    importClientsCsv,
    importPatientsCsv,
    importVaccinationsCsv,
    importSoapNotesCsv,
    setState,
    utils,
  ]);

  const selectedMigrationSourceName = migrationSourceName(migrationSource);
  const selectedMigrationSourceHint =
    migrationSourceExportHint(migrationSource);
  const isCustomMigrationSource = !MIGRATION_SOURCES.some(
    (source) => source.id === migrationSource,
  );
  const pathwayIntro = isAr
    ? pathway.value === "alongside"
      ? "ابدأ بخطوات صغيرة: انقل بعض السجلات الحقيقية بينما يبقى نظامك الحالي في مكانه."
      : pathway.value === "replace"
        ? "انتقل على مراحل: افحص الملاك والحيوانات والتطعيمات وملاحظات الزيارات قبل أن يغيّر فريقك سير العمل الفعلي."
        : pathway.value === "self_host"
          ? "أدوات الاستيراد والتصدير نفسها تعمل في النسخة المستضافة والمستضافة ذاتيًا من OpenVPM."
          : "احتفظ بالعيادة التجريبية طوال ما تحتاج، أو جرّب الاستيراد عندما تكون جاهزًا."
    : pathway.value === "alongside"
      ? "Start small: bring a few real records over while your current PIMS stays in place."
      : pathway.value === "replace"
        ? "Move in stages: check owners, pets, vaccines, and visit notes before your team changes live workflows."
        : pathway.value === "self_host"
          ? "The same import and export tools work in hosted and self-hosted OpenVPM."
          : "Keep the sample clinic as long as you need, or try an import when you are ready.";

  return (
    <div className="space-y-4">
      <p className="text-sm leading-6 text-slate-600">
        {pathwayIntro}{" "}
        {isAr
          ? "بياناتك ملكك ويمكنك تصديرها في أي وقت."
          : "You own your data and can export it any time."}
      </p>

      <div className="grid gap-3">
        <ChoiceCard
          active={choice === "import"}
          icon={<FileSpreadsheet className="h-5 w-5" aria-hidden="true" />}
          title={isAr ? "استيراد من ملف" : "Import from a file"}
          subtitle={
            isAr
              ? "انقل العملاء والحيوانات وسجل التطعيمات وملاحظات الزيارات."
              : "Bring clients, pets, vaccine history, and visit notes."
          }
          onClick={() => {
            if (
              importInputsBusy ||
              choice === "import" ||
              lastCommittedIndex >= 0 ||
              result
            )
              return;
            invalidatePendingFileReads();
            setChoice("import");
          }}
          disabled={
            importInputsBusy || lastCommittedIndex >= 0 || Boolean(result)
          }
        />
        {choice === "import" ? (
          <div className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
            <div className="space-y-1 text-xs text-slate-500">
              {knownCompletedModes.length > 0 ? (
                <p className="rounded-md border border-emerald-200 bg-emerald-50 p-3 font-medium text-emerald-900">
                  {isAr
                    ? `تمت مراجعة: ${migrationModeLabels(knownCompletedModes, true)}. أعد اختيار الملفات التي ما زلت تحتاج إلى إكمالها فقط. `
                    : `Already reviewed: ${migrationModeLabels(knownCompletedModes, false)}. Reselect only the files you still need to finish. `}
                  {migrationSourceLocked
                    ? isAr
                      ? `سيستمر هذا النقل في استخدام ${selectedMigrationSourceName} لتبقى معرّفات الملاك والمرضى المحفوظة مرتبطة.`
                      : `This migration will keep using ${selectedMigrationSourceName} so saved owner and patient IDs stay linked.`
                    : isAr
                      ? "لم تتغيّر أي سجلات في العيادة، لذا يمكنك اختيار مصدر مختلف."
                      : "No clinic records changed, so you can still choose a different source."}
                </p>
              ) : state.hasImportedData ? (
                <p className="rounded-md border border-emerald-200 bg-emerald-50 p-3 font-medium text-emerald-900">
                  {isAr
                    ? "تغييرات الاستيراد السابقة محفوظة بالفعل. إذا لم تكن متأكدًا من الملف الذي اكتمل، فإعادة اختياره آمنة لأن الصفوف المكررة تُتخطّى."
                    : "Earlier import changes are already saved. If you are unsure which file finished, reselecting it is safe because duplicate rows are skipped."}
                </p>
              ) : null}
              <p>
                {isAr
                  ? "أضف أي ملفات لديك. يفحص OpenVPM كل ملف بالترتيب، ولا يُستورد أي سجل حتى تراجع خطة ذلك الملف."
                  : "Add any files you have. OpenVPM checks each one in order. No records import until you review that file's plan."}
              </p>
              <p>
                {isAr
                  ? "استخدم المصدر نفسه للملفات الأربعة لتبقى معرّفات الملاك والمرضى مرتبطة. تظهر الصفوف التي بها مشكلات قبل أن تؤكّد."
                  : "Keep the same source for all four files so owner and patient IDs stay linked. Rows with issues are shown before you confirm."}
              </p>
              <p>
                {isAr
                  ? "المراحل المكتملة تبقى محفوظة. الملفات غير المكتملة تبقى في هذا الإعداد فقط، لذا أعد اختيارها إذا غادرت ثم عدت."
                  : "Completed stages stay saved. Unfinished files stay only in this setup, so reselect them if you leave and return."}
              </p>
            </div>
            <label className="block space-y-1.5 text-sm font-medium text-slate-700">
              <span>
                {isAr
                  ? "ما النظام الذي تنتقل منه؟"
                  : "Which system are you moving from?"}
              </span>
              <select
                value={migrationSource}
                disabled={importInputsBusy || migrationSourceLocked}
                onChange={(event) => {
                  const nextSource = event.target.value;
                  if (!isValidMigrationSource(nextSource)) return;
                  invalidatePendingFileReads();
                  setMigrationSource(nextSource);
                  setKnownCompletedModes([]);
                  clearAllImportReview();
                  setState({
                    migrationSource: nextSource,
                    migrationSourceHasCommittedChanges: false,
                    migrationCompletedModes: [],
                    hasPartialImport: false,
                  });
                }}
                className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm font-normal"
              >
                {isCustomMigrationSource ? (
                  <option value={migrationSource}>
                    {selectedMigrationSourceName}
                  </option>
                ) : null}
                {MIGRATION_SOURCES.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
              <p>{selectedMigrationSourceHint}</p>
            </div>
            <MigrationHelpRequest source={migrationSource} />

            <div className="space-y-4">
              {MIGRATION_STEPS.slice(0, 2).map((step, index) => (
                <ImportFileFields
                  key={step.mode}
                  stepNumber={index + 1}
                  step={step}
                  csv={csvByMode[step.mode]}
                  tooLarge={!csvMetaByMode[step.mode].sizeValid}
                  fileName={fileNameByMode[step.mode]}
                  locked={
                    importInputsBusy ||
                    isOnboardingImportModeLocked(
                      step.mode,
                      committedByMode,
                      Boolean(result),
                    )
                  }
                  onPickFile={(event) => onPickFile(event, step.mode)}
                  onChangeCsv={(value) => updateCsv(step.mode, value)}
                />
              ))}
            </div>

            <details
              className="group rounded-lg border border-slate-200 bg-white"
              open={historyExpanded}
              onToggle={(event) => setHistoryExpanded(event.currentTarget.open)}
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-3 text-sm font-medium text-slate-800">
                <span>
                  {isAr
                    ? "انقل أيضًا سجل التطعيمات والزيارات"
                    : "Also bring vaccine and visit history"}
                  <span className="ms-1 font-normal text-slate-500">
                    {isAr ? "(اختياري)" : "(optional)"}
                  </span>
                </span>
                <ChevronDown
                  className="h-4 w-4 text-slate-500 transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <div className="space-y-4 border-t border-slate-200 p-3">
                <p className="text-xs text-slate-500">
                  {isAr
                    ? "يُربط السجل فقط بمريض حقيقي مطابق بأمان. استخدم معرّف المريض نفسه من ملف الحيوانات كلما أمكن. يمكن أيضًا مطابقة الحيوانات الموجودة في OpenVPM ببريد المالك أو معرّف العميل مع اسم المريض."
                    : "History attaches only to a safely matched real patient. Use the same patient ID from the pet file whenever possible. Existing OpenVPM pets can also match by owner email or client ID plus patient name."}
                </p>
                {MIGRATION_STEPS.slice(2).map((step, index) => (
                  <ImportFileFields
                    key={step.mode}
                    stepNumber={index + 3}
                    step={step}
                    csv={csvByMode[step.mode]}
                    tooLarge={!csvMetaByMode[step.mode].sizeValid}
                    fileName={fileNameByMode[step.mode]}
                    locked={
                      importInputsBusy ||
                      isOnboardingImportModeLocked(
                        step.mode,
                        committedByMode,
                        Boolean(result),
                      )
                    }
                    onPickFile={(event) => onPickFile(event, step.mode)}
                    onChangeCsv={(value) => updateCsv(step.mode, value)}
                  />
                ))}
              </div>
            </details>

            {activeMode && activePreview ? (
              <div className="space-y-3" aria-live="polite">
                <div>
                  <p className="text-sm font-medium text-slate-800">
                    {isAr ? "معاينة تجريبية" : "Dry-run preview"}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {isAr
                      ? "لم يُستورد أي شيء من هذه المعاينة بعد. راجع التغييرات المخطّطة وكل مشكلة قبل أن تؤكّد."
                      : "No data in this preview has been imported yet. Review the planned changes and every issue before you confirm."}
                  </p>
                  <p className="mt-1 text-xs font-medium text-amber-800">
                    {isAr
                      ? "ابدأ بعيّنة صغيرة ممثّلة. لا يمكن التراجع عن الاستيراد المؤكّد بنقرة واحدة."
                      : "Start with a small representative sample. A confirmed import has no one-click rollback."}
                  </p>
                </div>
                <CsvPreviewCard mode={activeMode} preview={activePreview} />
                {previewChangeCount > 0 && activePreview.errors.length > 0 ? (
                  <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    {isAr
                      ? `يمكن استيراد ${formatNumber(previewChangeCount, locale)} تغيير صالح. راجع ${formatNumber(activePreview.errors.length, locale)} مشكلة. قد تُتخطّى بعض الصفوف المتأثرة أو تُستورد دون حقل اختياري. عدّل الملف أعلاه لإصلاحها، أو استورد التغييرات الصالحة الآن.`
                      : `${formatNumber(previewChangeCount, locale)} valid ${plural(previewChangeCount, "change", "changes")} can import. Review ${formatNumber(activePreview.errors.length, locale)} ${activePreview.errors.length === 1 ? "issue" : "issues"}. Some affected rows may be skipped or imported without an optional field. Edit the file above to fix them, or import the valid changes now.`}
                  </p>
                ) : null}
                {previewChangeCount === 0 && activePreview.total === 0 ? (
                  <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    {isAr
                      ? "لا يوجد في هذا الملف ما يمكن استيراده بعد. عدّل الملف لإصلاح المشكلات المذكورة، أو تخطَّ الملف للمتابعة بدونه."
                      : "Nothing in this file can be imported yet. Edit the file to fix the listed issues, or use Skip file to continue without it."}
                  </p>
                ) : null}
                {previewChangeCount === 0 && activePreview.total > 0 ? (
                  <p className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                    {isAr
                      ? "هذه الصفوف موجودة بالفعل أو لا يمكن مطابقتها. أكّد خطة عدم التغيير للمتابعة، أو عدّل الملف أعلاه."
                      : "These rows are already present or cannot be matched. Confirm the reviewed no-change plan to continue, or edit the file above."}
                  </p>
                ) : null}
              </div>
            ) : null}

            {readingFiles ? (
              <p
                className="flex items-center gap-2 text-xs text-slate-500"
                role="status"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                {isAr ? "جارٍ قراءة الملف المحدد" : "Reading the selected file"}
              </p>
            ) : importing ? (
              <p
                className="flex items-center gap-2 text-xs text-slate-500"
                role="status"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                {previewReady
                  ? isAr
                    ? "جارٍ استيراد بياناتك"
                    : "Importing your data"
                  : isAr
                    ? "جارٍ فحص بياناتك"
                    : "Checking your data"}
              </p>
            ) : null}

            {importRecoveryMessage ? (
              <div
                className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
                role="status"
                aria-live="polite"
              >
                {importRecoveryMessage}
              </div>
            ) : null}

            {result ? <ImportResultCard result={result} /> : null}

            {!importRecoveryMessage &&
            (importClientsCsv.error ||
              importPatientsCsv.error ||
              importVaccinationsCsv.error ||
              importSoapNotesCsv.error) ? (
              <p className="text-xs text-red-700" role="alert">
                {isAr
                  ? "تعذّر إكمال الاستيراد. حاول مرة أخرى."
                  : (importClientsCsv.error?.message ??
                    importPatientsCsv.error?.message ??
                    importVaccinationsCsv.error?.message ??
                    importSoapNotesCsv.error?.message)}
              </p>
            ) : null}
          </div>
        ) : null}

        <ChoiceCard
          active={choice === "api"}
          icon={<PlugZap className="h-5 w-5" aria-hidden="true" />}
          title={isAr ? "الربط لاحقًا عبر API" : "Connect later by API"}
          subtitle={
            isAr
              ? "انقل البيانات من نظام آخر متى شئت."
              : "Move data in from another system whenever you want."
          }
          onClick={() => {
            if (importInputsBusy || lastCommittedIndex >= 0 || result) return;
            invalidatePendingFileReads();
            setChoice("api");
            clearAllImportReview();
          }}
          disabled={
            importInputsBusy || lastCommittedIndex >= 0 || Boolean(result)
          }
        />
        {choice === "api" ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 text-sm text-slate-600">
            <p>
              {isAr
                ? "بياناتك تبقى ملكك، ويمكنك الربط عبر API في الوقت الذي يناسبك. ستجد مفاتيحك وأدوات الاستيراد في الإعدادات."
                : "Your data stays yours, and you can connect by API on your own schedule. Find your keys and import tools in settings."}
            </p>
            <Link
              href="/settings?tab=data"
              className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-emerald-700 hover:underline"
            >
              {isAr ? "افتح الإعدادات" : "Open settings"}
              <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden="true" />
            </Link>
          </div>
        ) : null}

        <ChoiceCard
          active={choice === "keep"}
          icon={<Sparkles className="h-5 w-5" aria-hidden="true" />}
          title={
            isAr ? "الإبقاء على البيانات التجريبية حاليًا" : "Keep the sample data for now"
          }
          subtitle={
            state.hasImportedData
              ? isAr
                ? "تم حفظ بيانات حقيقية، لذا ستُحذف السجلات التجريبية عند انتهاء الإعداد."
                : "Real data is saved, so sample records will be removed when setup finishes."
              : isAr
                ? "استكشف بالحيوانات التجريبية التي جهّزناها لك."
                : "Explore with the example pets we set up for you."
          }
          onClick={() => {
            if (
              state.hasImportedData ||
              importInputsBusy ||
              lastCommittedIndex >= 0 ||
              result
            )
              return;
            invalidatePendingFileReads();
            setChoice("keep");
            clearAllImportReview();
            setState({ keepSampleData: true, hasPartialImport: false });
          }}
          disabled={
            state.hasImportedData ||
            importInputsBusy ||
            lastCommittedIndex >= 0 ||
            Boolean(result)
          }
        />
      </div>
    </div>
  );
}

function ImportFileFields({
  stepNumber,
  step,
  csv,
  tooLarge,
  fileName,
  locked,
  onPickFile,
  onChangeCsv,
}: {
  stepNumber: number;
  step: (typeof MIGRATION_STEPS)[number];
  csv: string;
  tooLarge: boolean;
  fileName: string;
  locked: boolean;
  onPickFile: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onChangeCsv: (value: string) => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const label = stepLabel(step.mode, isAr);
  const [showPasteEditor, setShowPasteEditor] = useState(false);
  useEffect(() => {
    if (fileName) setShowPasteEditor(false);
  }, [fileName]);
  const textareaId = `${step.mode}-csv-text`;
  const errorId = `${step.mode}-csv-size-error`;
  return (
    <div className="space-y-1.5 rounded-md border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-slate-700">
          {stepNumber}. {label}
        </span>
        <span className="text-[11px] text-slate-400">CSV</span>
      </div>
      <p className="text-xs text-slate-500">
        {isAr ? "الأعمدة: " : "Columns: "}
        <span dir="ltr">{step.columnHint}</span>
      </p>
      <input
        type="file"
        disabled={locked}
        accept=".csv,text/csv"
        onChange={onPickFile}
        className={fileInputClass}
        aria-label={
          isAr
            ? `اختر ملف CSV لـ ${label}`
            : `Choose a ${step.label.toLowerCase()} CSV file`
        }
      />
      {fileName ? (
        <p className="text-xs text-emerald-700">
          {isAr ? "تم تحميل " : "Loaded "}
          <span dir="ltr">{fileName}</span>
        </p>
      ) : null}
      {!locked ? (
        <button
          type="button"
          className="text-xs font-medium text-emerald-700 underline underline-offset-2"
          onClick={() => setShowPasteEditor((current) => !current)}
          aria-expanded={showPasteEditor}
        >
          {showPasteEditor
            ? isAr
              ? "إخفاء نص CSV"
              : "Hide CSV text"
            : fileName
              ? isAr
                ? "مراجعة نص الملف أو تعديله"
                : "Review or edit file text"
              : isAr
                ? "الصق نص CSV بدلًا من ذلك"
                : "Paste CSV text instead"}
        </button>
      ) : null}
      {showPasteEditor ? (
        <textarea
          id={textareaId}
          rows={3}
          className={textareaClass}
          value={csv}
          disabled={locked}
          maxLength={IMPORT_CSV_MAX_BYTES}
          aria-label={
            isAr
              ? `الصق نص CSV لـ ${label}`
              : `Paste ${step.label.toLowerCase()} CSV text`
          }
          dir="ltr"
          aria-invalid={tooLarge || undefined}
          aria-describedby={tooLarge ? errorId : undefined}
          onChange={(event) => onChangeCsv(event.target.value)}
          placeholder={step.placeholder}
        />
      ) : null}
      {tooLarge ? (
        <p id={errorId} className="text-xs text-red-700">
          {isAr
            ? `يجب ألا يتجاوز ملف ${label} 5 ميغابايت.`
            : `${step.label} CSV must be 5 MB or less.`}
        </p>
      ) : null}
    </div>
  );
}

function CsvPreviewCard({
  mode,
  preview,
}: {
  mode: MigrationImportMode;
  preview: CsvPreview;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const step = MIGRATION_STEPS.find((candidate) => candidate.mode === mode)!;
  const unmatched =
    mode === "patients"
      ? preview.unmatchedClient
      : mode === "vaccinations" || mode === "soapNotes"
        ? preview.unmatchedPatient
        : undefined;
  const needsAttention =
    preview.errors.length > 0 ||
    (preview.duplicates ?? 0) > 0 ||
    (unmatched ?? 0) > 0;

  return (
    <div className="rounded-md border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-slate-800">
          {stepLabel(mode, isAr)}
        </p>
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-xs font-medium",
            needsAttention
              ? "bg-amber-50 text-amber-700"
              : "bg-emerald-50 text-emerald-700",
          )}
        >
          {isAr
            ? needsAttention
              ? "جاهز مع مشكلات للمراجعة"
              : preview.willInsert + (preview.willReconcile ?? 0) > 0
                ? "جاهز"
                : "لا حاجة لتغييرات"
            : needsAttention
              ? "Ready with issues to review"
              : preview.willInsert + (preview.willReconcile ?? 0) > 0
                ? "Ready"
                : "No changes needed"}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <ImportStat
          label={isAr ? "صفوف صالحة مقروءة" : "Valid rows parsed"}
          value={preview.total}
        />
        <ImportStat
          label={isAr ? "سيتم استيرادها" : "Will import"}
          value={preview.willInsert}
        />
        {(preview.willReconcile ?? 0) > 0 ? (
          <ImportStat
            label={isAr ? "معرّفات للربط" : "IDs to connect"}
            value={preview.willReconcile ?? 0}
          />
        ) : null}
        {typeof preview.duplicates === "number" ? (
          <ImportStat
            label={isAr ? "مكررات" : "Duplicates"}
            value={preview.duplicates}
          />
        ) : null}
        {typeof unmatched === "number" ? (
          <ImportStat
            label={
              isAr
                ? (MIGRATION_STEP_LABELS_AR[mode].unmatchedLabel ?? "غير مطابق")
                : (step.unmatchedLabel ?? "Unmatched")
            }
            value={unmatched}
          />
        ) : null}
        <ImportStat
          label={isAr ? "المشكلات" : "Issues"}
          value={preview.errors.length}
        />
      </div>
      {preview.errors.length > 0 ? (
        <ImportIssues
          errors={preview.errors}
          fileName={`openvpm-${mode}-preview-issues.txt`}
        />
      ) : null}
    </div>
  );
}

function ImportResultCard({ result }: { result: OnboardingImportSummary }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const n = (value: number) => formatNumber(value, locale);
  const changeCount = onboardingImportChangeCount(result);
  const hasIssues = result.errors.length > 0;
  return (
    <div
      className={cn(
        "rounded-md border p-3 text-xs",
        hasIssues
          ? "border-amber-200 bg-amber-50 text-amber-900"
          : "border-emerald-200 bg-emerald-50 text-emerald-900",
      )}
      aria-live="polite"
    >
      <p className="font-medium">
        {hasIssues
          ? isAr
            ? "اكتملت المراجعة مع وجود مشكلات. "
            : "Review completed with issues. "
          : ""}
        {changeCount > 0
          ? isAr
            ? `تمت إضافة ${n(result.imported.clients)} عميل، و${n(result.imported.patients)} حيوان، و${n(result.imported.vaccinations)} سجل تطعيم، و${n(result.imported.soapNotes)} ملاحظة زيارة.`
            : `Added ${n(result.imported.clients)} ${plural(result.imported.clients, "client", "clients")}, ${n(result.imported.patients)} ${plural(result.imported.patients, "pet", "pets")}, ${n(result.imported.vaccinations)} vaccine ${plural(result.imported.vaccinations, "record", "records")}, and ${n(result.imported.soapNotes)} visit ${plural(result.imported.soapNotes, "note", "notes")}.`
          : isAr
            ? "اكتملت المراجعة. لم تكن هناك حاجة لسجلات جديدة."
            : "Review complete. No new records were needed."}
        {result.reconciled > 0
          ? isAr
            ? ` تم ربط ${n(result.reconciled)} معرّف لسجلات موجودة.`
            : ` Connected ${n(result.reconciled)} existing record ${plural(result.reconciled, "ID", "IDs")}.`
          : ""}
      </p>
      {result.errors.length > 0 ? (
        <>
          <ImportIssues
            errors={result.errors}
            fileName="openvpm-import-issues.txt"
          />
          <Link
            href="/settings?tab=data"
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex items-center gap-1 font-medium text-amber-950 underline underline-offset-2"
          >
            {isAr
              ? "أصلح السجلات المتخطّاة من الإعدادات ثم البيانات"
              : "Fix skipped records in Settings, then Data"}
            <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden="true" />
          </Link>
        </>
      ) : null}
      <p className="mt-2">
        {isAr ? "اضغط متابعة عندما تكون جاهزًا." : "Press Continue when you are ready."}
      </p>
    </div>
  );
}

function ImportIssues({
  errors,
  fileName,
}: {
  errors: string[];
  fileName: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const visibleErrors = errors.slice(0, 5);
  return (
    <div className="mt-3 text-xs text-amber-800">
      <ul className="max-h-24 list-disc space-y-0.5 overflow-y-auto ps-4">
        {visibleErrors.map((error, index) => (
          <li key={index}>{error}</li>
        ))}
      </ul>
      {errors.length > 0 ? (
        <button
          type="button"
          className="mt-2 font-medium text-amber-900 underline underline-offset-2"
          onClick={() => downloadIssueReport(errors, fileName)}
        >
          {isAr
            ? errors.length === 1
              ? "تنزيل تقرير المشكلة"
              : `تنزيل جميع المشكلات (${formatNumber(errors.length, locale)})`
            : null}
          {isAr ? null : "Download "}
          {isAr
            ? null
            : errors.length === 1
              ? "issue report"
              : `all ${errors.length} issues`}
        </button>
      ) : null}
    </div>
  );
}

function ImportStat({ label, value }: { label: string; value: number }) {
  const { locale } = useTranslation();
  return (
    <div className="rounded bg-slate-100 px-2 py-1.5">
      <p className="text-[11px] text-slate-500">{label}</p>
      <p className="text-sm font-semibold text-slate-900">
        {formatNumber(value, locale)}
      </p>
    </div>
  );
}

function ChoiceCard({
  active,
  icon,
  title,
  subtitle,
  onClick,
  disabled = false,
}: {
  active: boolean;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={cn(
        "flex items-start gap-3 rounded-lg border bg-white p-4 text-start transition-colors disabled:cursor-not-allowed disabled:opacity-60",
        active
          ? "border-emerald-300 ring-1 ring-emerald-300"
          : "border-slate-200 hover:border-slate-300",
      )}
    >
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-md",
          active
            ? "bg-emerald-100 text-emerald-700"
            : "bg-slate-100 text-slate-500",
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-slate-900">
          {title}
        </span>
        <span className="mt-0.5 block text-xs text-slate-500">{subtitle}</span>
      </span>
      {active ? (
        <Check className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
      ) : null}
    </button>
  );
}

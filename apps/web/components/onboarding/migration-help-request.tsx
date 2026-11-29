"use client";

import { Check, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";

/**
 * Requests a hands-on migration review without asking a clinic to email PHI or
 * expose an export through a public link. The server marker is idempotent and
 * also feeds the existing activation-recovery queue.
 */
export function MigrationHelpRequest({ source }: { source: string }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const state = trpc.settings.getOnboardingState.useQuery();
  const request = trpc.settings.requestMigrationHelp.useMutation({
    onSuccess: async (result) => {
      utils.settings.getOnboardingState.setData(undefined, (previous) =>
        previous
          ? {
              ...previous,
              setupHelpRequestedAt:
                previous.setupHelpRequestedAt ?? result.requestedAt,
              setupHelpRequestKind: "migration",
              setupHelpMigrationSource: result.source,
              migrationHelpRequestedAt: result.requestedAt,
            }
          : previous,
      );
      await utils.settings.getOnboardingState.invalidate();
      toast.success(isAr ? "تم طلب مراجعة النقل" : "Migration review requested");
    },
    onError: (error) =>
      toast.error(
        isAr
          ? "تعذّر إرسال طلب مراجعة النقل. حاول مرة أخرى."
          : error.message,
      ),
  });

  const requestedAt = state.data?.migrationHelpRequestedAt ?? null;

  return (
    <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3">
      <div className="flex items-start gap-2.5">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-emerald-900">
            {requestedAt
              ? isAr
                ? "تم طلب مراجعة النقل"
                : "Migration review requested"
              : isAr
                ? "هل تريد أن نراجع ملف التصدير أولًا؟"
                : "Want us to review the export first?"}
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            {requestedAt
              ? isAr
                ? "سنتواصل مع مسؤول عيادتك بخطة نقل ومراجعة خاصة. أبقِ الملفات في مكانها حتى ذلك الحين."
                : "We will contact your clinic admin with a private transfer and review plan. Keep the files where they are until then."
              : isAr
                ? "اطلب مراجعة عملية قبل الاستيراد. لا ترسل ملفات المرضى بالبريد الإلكتروني ولا تستخدم مجلدًا مفتوحًا لأي شخص لديه الرابط. سنتواصل مع مسؤول عيادتك بخطة نقل خاصة."
                : "Request a hands-on review before importing. Do not email patient files or use an Anyone-with-the-link folder. We will contact your clinic admin with a private transfer plan."}
          </p>
          {requestedAt ? (
            <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-800">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              {isAr ? "تم حفظ الطلب" : "Request saved"}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => request.mutate({ source })}
              disabled={request.isPending || state.isLoading}
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-60"
            >
              {request.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {isAr ? "اطلب مراجعة نقل خاصة" : "Request a private migration review"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

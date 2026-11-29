"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Loader2,
  MessageSquare,
  Phone,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  defaultMessagingSetupMode,
  setupModeTitle,
  type MessagingSetupMode,
} from "@/lib/messaging/setup-wizard";
import {
  isMessagingAreaCodeInputValid,
  MESSAGING_AREA_CODE_LENGTH,
} from "@/lib/messaging/policy";
import { toast } from "sonner";
import { formatNumber, useTranslation } from "@/lib/i18n";

export type MessagingSetupLocation = {
  locationId: string;
  name: string;
  isPrimary: boolean;
  existingPhone: string | null;
  messaging: {
    senderE164: string | null;
    messagingProfileId: string | null;
    numberSource: "hosted" | "purchased" | "toll_free" | null;
    registrationStatus:
      | "not_started"
      | "pending"
      | "active"
      | "action_required"
      | "failed"
      | "suspended";
    registrationDetail: string | null;
    providerProfileReady?: boolean;
    providerProfileSyncedAt?: Date | string | null;
    providerProfileAttestationFresh?: boolean;
    enabled: boolean;
    launchEligible?: boolean;
  } | null;
};

type Step = "choose" | "confirm" | "registration" | "done";
type SearchNumber = {
  phoneNumber: string;
  upfrontCost: string;
  monthlyCost: string;
  currency: string;
};

/** Format a provider's raw cost (e.g. "1.00000") using its quoted currency. */
function formatCost(cost: string, currency: string, locale: string): string {
  const value = Number(cost);
  if (!Number.isFinite(value)) return `${cost} ${currency}`;
  try {
    return formatNumber(value, locale, {
      style: "currency",
      currency,
    });
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

const STEPS: { id: Step; title: string; titleAr: string }[] = [
  { id: "choose", title: "Choose a texting number", titleAr: "اختر رقماً للرسائل النصية" },
  { id: "confirm", title: "Confirm the number", titleAr: "تأكيد الرقم" },
  { id: "registration", title: "Review and purchase", titleAr: "المراجعة والشراء" },
  {
    id: "done",
    title: "Number ordered; registration not started",
    titleAr: "تم طلب الرقم؛ لم يبدأ التسجيل بعد",
  },
];

export function MessagingWizard({
  location,
  hosted,
  open,
  onOpenChange,
  onChanged,
}: {
  location: MessagingSetupLocation | null;
  hosted: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const defaultMode = useMemo(
    () => defaultMessagingSetupMode(location?.existingPhone),
    [location?.existingPhone],
  );
  const [step, setStep] = useState<Step>("choose");
  const [mode, setMode] = useState<MessagingSetupMode>(defaultMode);
  const [eligibility, setEligibility] = useState<{
    eligible: boolean;
    detail?: string;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [areaCode, setAreaCode] = useState("");
  const [numbers, setNumbers] = useState<SearchNumber[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [selectedNumber, setSelectedNumber] = useState<SearchNumber | null>(
    null,
  );
  const [provisionedSender, setProvisionedSender] = useState<string | null>(
    null,
  );
  const [chargeAcknowledged, setChargeAcknowledged] = useState(false);

  useEffect(() => {
    if (!open || !location) return;
    setStep("choose");
    setMode(defaultMessagingSetupMode(location.existingPhone));
    setEligibility(null);
    setChecking(false);
    setAreaCode("");
    setNumbers([]);
    setHasSearched(false);
    setSelectedNumber(null);
    setProvisionedSender(null);
    setChargeAcknowledged(false);
  }, [open, location]);

  const provision = trpc.messaging.provisionNumber.useMutation({
    onSuccess: (result) => {
      setProvisionedSender(result.senderE164);
      setStep("done");
      toast.success(
        isAr
          ? "تم قبول طلب الرقم. يبقى الإرسال متوقفاً حتى موافقة المشغّل."
          : "Number order accepted. Sending stays off until carrier approval.",
      );
      onChanged();
    },
    onError: (e) => toast.error(e.message),
  });

  // Full-screen modal: Escape closes it like other dialogs, except while a
  // number order is in flight.
  const provisionPending = provision.isPending;
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !provisionPending) onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, provisionPending, onOpenChange]);

  if (!open || !location) return null;
  const activeLocation = location;

  const currentIndex = STEPS.findIndex((s) => s.id === step);
  const canContinue =
    step === "choose" ||
    step === "done" ||
    (step === "confirm" &&
      ((mode === "host" && eligibility?.eligible === true) ||
        (mode === "buy" && Boolean(selectedNumber)))) ||
    (step === "registration" &&
      mode === "buy" &&
      Boolean(selectedNumber) &&
      chargeAcknowledged);

  async function checkExisting() {
    if (!location) return;
    setChecking(true);
    try {
      const result = await utils.messaging.checkEligibility.fetch({
        locationId: location.locationId,
      });
      setEligibility(result);
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : isAr
            ? "تعذّر التحقق من الأهلية"
            : "Eligibility check failed",
      );
    } finally {
      setChecking(false);
    }
  }

  async function searchNumbers() {
    if (!isMessagingAreaCodeInputValid(areaCode)) return;
    setChecking(true);
    setChargeAcknowledged(false);
    setSelectedNumber(null);
    setHasSearched(false);
    try {
      const result = await utils.messaging.searchNumbers.fetch(
        areaCode ? { areaCode } : {},
      );
      setNumbers(result);
      setSelectedNumber(result[0] ?? null);
      setHasSearched(true);
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : isAr
            ? "تعذّر البحث عن الأرقام"
            : "Number search failed",
      );
    } finally {
      setChecking(false);
    }
  }

  function handleContinue() {
    if (step === "choose") {
      setStep("confirm");
      return;
    }
    if (step === "confirm") {
      if (mode === "host" && eligibility === null) {
        void checkExisting();
        return;
      }
      if (mode === "buy" && numbers.length === 0) {
        void searchNumbers();
        return;
      }
      setStep("registration");
      return;
    }
    if (step === "registration") {
      if (mode !== "buy" || !selectedNumber || !chargeAcknowledged) return;
      provision.mutate({
        locationId: activeLocation.locationId,
        mode: "buy",
        action: "start",
        phoneNumber: selectedNumber.phoneNumber,
        quote: {
          upfrontCost: selectedNumber.upfrontCost,
          monthlyCost: selectedNumber.monthlyCost,
          currency: selectedNumber.currency,
        },
        confirmProviderCharges: true,
      });
      return;
    }
    onOpenChange(false);
  }

  function handleBack() {
    // Once the number is ordered there is nothing to go back to: returning to
    // the purchase step would let the clinic buy a second number.
    if (step === "choose" || step === "done" || provision.isPending) return;
    const previous = STEPS[Math.max(0, currentIndex - 1)]?.id ?? "choose";
    setStep(previous);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isAr ? "إعداد الرسائل النصية" : "Set up texting"}
      className="fixed inset-0 z-[90] overflow-y-auto bg-[linear-gradient(135deg,#f8fafc_0%,#ecfdf5_52%,#f0fdfa_100%)] p-4 text-slate-950 sm:p-6"
    >
      <div className="flex min-h-full items-center justify-center">
        <div className="w-full max-w-2xl rounded-2xl border border-white/80 bg-white p-6 shadow-xl shadow-emerald-200/30 sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-2 text-sm font-medium text-emerald-700">
                <MessageSquare className="h-4 w-4" aria-hidden="true" />
                {isAr ? "إعداد الرسائل النصية" : "Texting setup"}
              </div>
              <h2 className="mt-4 font-heading text-2xl font-bold tracking-tight text-slate-950">
                {isAr ? STEPS[currentIndex]?.titleAr : STEPS[currentIndex]?.title}
              </h2>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                {location.name}
                {location.isPrimary
                  ? isAr
                    ? " (الفرع الرئيسي)"
                    : " primary location"
                  : ""}
              </p>
            </div>
            <button
              type="button"
              aria-label={isAr ? "إغلاق إعداد الرسائل النصية" : "Close texting setup"}
              onClick={() => onOpenChange(false)}
              disabled={provision.isPending}
              className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-5 flex gap-1.5" aria-hidden="true">
            {STEPS.map((s, i) => (
              <span
                key={s.id}
                className={cn(
                  "h-1.5 flex-1 rounded-full transition-colors",
                  i <= currentIndex ? "bg-emerald-500" : "bg-slate-200",
                )}
              />
            ))}
          </div>

          <div className="mt-6 min-h-[18rem]">
            {step === "choose" ? (
              <ChooseStep
                mode={mode}
                setMode={(nextMode) => {
                  setMode(nextMode);
                  setChargeAcknowledged(false);
                }}
                existingPhone={location.existingPhone}
              />
            ) : null}
            {step === "confirm" ? (
              <ConfirmStep
                hosted={hosted}
                mode={mode}
                location={location}
                eligibility={eligibility}
                checking={checking}
                checkExisting={checkExisting}
                areaCode={areaCode}
                setAreaCode={(nextAreaCode) => {
                  setAreaCode(nextAreaCode);
                  setNumbers([]);
                  setHasSearched(false);
                  setSelectedNumber(null);
                  setChargeAcknowledged(false);
                }}
                numbers={numbers}
                hasSearched={hasSearched}
                selectedNumber={selectedNumber}
                setSelectedNumber={(number) => {
                  setSelectedNumber(number);
                  setChargeAcknowledged(false);
                }}
                searchNumbers={searchNumbers}
              />
            ) : null}
            {step === "registration" ? (
              <RegistrationStep
                hosted={hosted}
                mode={mode}
                location={location}
                selectedNumber={selectedNumber}
                chargeAcknowledged={chargeAcknowledged}
                setChargeAcknowledged={setChargeAcknowledged}
              />
            ) : null}
            {step === "done" ? (
              <DoneStep sender={provisionedSender} hosted={hosted} />
            ) : null}
          </div>

          <div className="mt-6 flex items-center justify-between border-t border-slate-200 pt-5">
            <Button
              type="button"
              variant="ghost"
              onClick={handleBack}
              disabled={step === "choose" || step === "done" || provision.isPending}
            >
              <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              {isAr ? "رجوع" : "Back"}
            </Button>
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-500">
                {isAr
                  ? `الخطوة ${currentIndex + 1} من ${STEPS.length}`
                  : `Step ${currentIndex + 1} of ${STEPS.length}`}
              </span>
              <Button
                type="button"
                onClick={handleContinue}
                disabled={!canContinue || checking || provision.isPending}
              >
                {checking || provision.isPending ? (
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                ) : null}
                {continueLabel({ step, mode, eligibility, numbers, isAr })}
                {step !== "done" && !checking && !provision.isPending ? (
                  <ArrowRight className="ms-2 h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                ) : null}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ChooseStep({
  mode,
  setMode,
  existingPhone,
}: {
  mode: MessagingSetupMode;
  setMode: (mode: MessagingSetupMode) => void;
  existingPhone: string | null;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div className="space-y-4">
      <p className="text-sm leading-6 text-slate-600">
        {isAr
          ? "يُعدّ OpenVPM حالياً رقماً محلياً جديداً للرسائل النصية، ويبقى خط الاتصال الصوتي الحالي لعيادتك كما هو."
          : "OpenVPM currently sets up a new local number for texting. Your clinic’s existing voice line stays unchanged."}
      </p>
      <div className="w-full rounded-xl border border-slate-200 bg-slate-50 p-4 text-start">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 text-slate-500" aria-hidden="true" />
          <div>
            <p className="font-medium text-slate-950">
              {isAr
                ? "الرسائل من الرقم الحالي غير متاحة بعد"
                : "Existing-number texting is not available yet"}
            </p>
            <p className="mt-1 text-sm text-slate-600">
              {isAr ? (
                existingPhone ? (
                  <>
                    <span dir="ltr">{existingPhone}</span> لن يُنقل أو يُستضاف أو يتغير.
                  </>
                ) : (
                  "لن يُنقل خط هاتف عيادتك أو يُستضاف أو يتغير."
                )
              ) : existingPhone
                ? `${existingPhone} will not be ported, hosted, or changed.`
                : "Your clinic phone line will not be ported, hosted, or changed."}
            </p>
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={() => setMode("buy")}
        className={cn(
          "w-full rounded-xl border p-4 text-start transition-colors",
          mode === "buy"
            ? "border-emerald-500 bg-emerald-50"
            : "border-slate-200 hover:border-emerald-300",
        )}
      >
        <div className="flex items-start gap-3">
          <Phone className="mt-0.5 h-5 w-5 text-emerald-600" aria-hidden="true" />
          <div>
            <p className="font-medium text-slate-950">
              {isAr
                ? "احصل على رقم محلي جديد للرسائل"
                : "Get a new local texting number"}
            </p>
            <p className="mt-1 text-sm text-slate-600">
              {isAr
                ? "اختر رقماً محلياً للرسائل الصادرة وردود العملاء."
                : "Choose a local number for outbound texts and client replies."}
            </p>
          </div>
        </div>
      </button>
    </div>
  );
}

function ConfirmStep({
  hosted,
  mode,
  location,
  eligibility,
  checking,
  checkExisting,
  areaCode,
  setAreaCode,
  numbers,
  hasSearched,
  selectedNumber,
  setSelectedNumber,
  searchNumbers,
}: {
  hosted: boolean;
  mode: MessagingSetupMode;
  location: MessagingSetupLocation;
  eligibility: { eligible: boolean; detail?: string } | null;
  checking: boolean;
  checkExisting: () => void;
  areaCode: string;
  setAreaCode: (areaCode: string) => void;
  numbers: SearchNumber[];
  hasSearched: boolean;
  selectedNumber: SearchNumber | null;
  setSelectedNumber: (number: SearchNumber) => void;
  searchNumbers: () => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  if (mode === "host") {
    return (
      <div className="space-y-5">
        <p className="text-sm leading-6 text-slate-600">
          {isAr ? (
            <>
              سنتحقق مما إذا كان{" "}
              <span dir="ltr">{location.existingPhone ?? "هذا الرقم"}</span>{" "}
              يمكن تفعيل الرسائل عليه دون نقل الخدمة الصوتية.
            </>
          ) : (
            <>
              We will check whether {location.existingPhone ?? "this number"} can be
              text-enabled without porting voice service.
            </>
          )}
        </p>
        {eligibility === null ? (
          <Button type="button" variant="outline" onClick={checkExisting} disabled={checking}>
            {checking ? (
              <Loader2 className="me-2 h-4 w-4 animate-spin" />
            ) : (
              <Search className="me-2 h-4 w-4" />
            )}
            {isAr ? "التحقق من الأهلية" : "Check eligibility"}
          </Button>
        ) : eligibility.eligible ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <p className="flex items-center gap-2 text-sm font-medium text-emerald-800">
              <Check className="h-4 w-4" aria-hidden="true" />
              {isAr ? "مؤهل لتفعيل الرسائل" : "Eligible to text-enable"}
            </p>
            <p className="mt-2 text-sm text-emerald-700">
              {isAr
                ? "تابع لمراجعة خطوة تسجيل المشغّل."
                : "Continue to review the carrier registration step."}
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm font-medium text-amber-900">
              {isAr ? "هذا الرقم غير مؤهل بعد." : "This number is not eligible yet."}
            </p>
            <p className="mt-2 text-sm text-amber-800">
              {eligibility.detail ??
                (isAr
                  ? "اختر رقماً محلياً جديداً بدلاً منه، أو حدّث هاتف الفرع."
                  : "Choose a new local number instead, or update the location phone.")}
            </p>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {isAr ? (
        <p className="text-sm leading-6 text-slate-600">
          ابحث عن رقم محلي. سيُخصَّص الرقم المختار لهذا الفرع، ولن يبدأ تسجيل
          المشغّل حتى تُكمل بيانات العيادة و
          {hosted ? "يراجعها OpenVPM." : "يُنهي المسؤول تفعيل المزوّد."}
        </p>
      ) : (
      <p className="text-sm leading-6 text-slate-600">
        Search for a local number. The selected number will be assigned to this
        location. Carrier registration remains not started until you complete
        the clinic details and{" "}
        {hosted
          ? "OpenVPM reviews them."
          : "your administrator finishes provider activation."}
      </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1.5">
          <span className="text-xs font-medium text-slate-600">
            {isAr ? "رمز المنطقة" : "Area code"}
          </span>
          <Input
            dir="ltr"
            value={areaCode}
            onChange={(e) =>
              setAreaCode(
                e.target.value
                  .replace(/\D/g, "")
                  .slice(0, MESSAGING_AREA_CODE_LENGTH),
              )
            }
            maxLength={MESSAGING_AREA_CODE_LENGTH}
            inputMode="numeric"
            pattern={`\\d{${MESSAGING_AREA_CODE_LENGTH}}`}
            placeholder="415"
            className="w-28 border-slate-300"
          />
        </label>
        <Button
          type="button"
          variant="outline"
          onClick={searchNumbers}
          disabled={checking || !isMessagingAreaCodeInputValid(areaCode)}
        >
          {checking ? (
            <Loader2 className="me-2 h-4 w-4 animate-spin" />
          ) : (
            <Search className="me-2 h-4 w-4" />
          )}
          {isAr ? "البحث عن أرقام" : "Search numbers"}
        </Button>
      </div>
      {numbers.length > 0 ? (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200">
          {numbers.map((n) => (
            <button
              type="button"
              key={n.phoneNumber}
              onClick={() => setSelectedNumber(n)}
              aria-pressed={selectedNumber?.phoneNumber === n.phoneNumber}
              className={cn(
                "flex w-full items-center justify-between gap-3 px-4 py-3 text-start text-sm transition-colors",
                selectedNumber?.phoneNumber === n.phoneNumber
                  ? "bg-emerald-50"
                  : "hover:bg-slate-50",
              )}
            >
              <span className="font-medium text-slate-950" dir="ltr">
                {n.phoneNumber}
              </span>
              <span className="flex items-center gap-2">
                <span className="text-xs text-slate-500">
                  {isAr
                    ? `${formatCost(n.upfrontCost, n.currency, locale)} اليوم · ${formatCost(n.monthlyCost, n.currency, locale)} شهرياً`
                    : `${formatCost(n.upfrontCost, n.currency, locale)} today · ${formatCost(n.monthlyCost, n.currency, locale)}/mo`}
                </span>
                {selectedNumber?.phoneNumber === n.phoneNumber ? (
                  <Badge variant="success">{isAr ? "محدد" : "Selected"}</Badge>
                ) : null}
              </span>
            </button>
          ))}
        </div>
      ) : hasSearched ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {isAr
            ? "لم يُرجع أي رقم متاح سعراً كاملاً للرسوم الأولية والشهرية والعملة. لا يمكن اختيار أو شراء أي رقم؛ أعد البحث لاحقاً."
            : "No available numbers returned a complete upfront price, monthly price, and currency. Nothing can be selected or purchased; search again later."}
        </div>
      ) : null}
    </div>
  );
}

function RegistrationStep({
  hosted,
  mode,
  location,
  selectedNumber,
  chargeAcknowledged,
  setChargeAcknowledged,
}: {
  hosted: boolean;
  mode: MessagingSetupMode;
  location: MessagingSetupLocation;
  selectedNumber: SearchNumber | null;
  chargeAcknowledged: boolean;
  setChargeAcknowledged: (checked: boolean) => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const number =
    mode === "host"
      ? (location.existingPhone ?? (isAr ? "رقمك" : "your number"))
      : selectedNumber?.phoneNumber;
  const modeTitle = isAr
    ? mode === "host"
      ? "الرسائل من الرقم الحالي غير متاحة"
      : "احصل على رقم محلي جديد"
    : setupModeTitle(mode);

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 p-4">
        <p className="text-sm font-medium text-slate-950">{modeTitle}</p>
        <p className="mt-1 text-sm text-slate-600" dir="ltr">
          {number}
        </p>
      </div>
      {mode === "buy" && selectedNumber ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm font-medium text-amber-950">
            {isAr ? "رسوم المزوّد" : "Provider charges"}
          </p>
          <p className="mt-2 text-sm text-amber-900">
            {isAr
              ? `${formatCost(selectedNumber.upfrontCost, selectedNumber.currency, locale)} تُستحق الآن، ثم ${formatCost(selectedNumber.monthlyCost, selectedNumber.currency, locale)} شهرياً للرقم.`
              : `${formatCost(selectedNumber.upfrontCost, selectedNumber.currency, locale)} due now, then ${formatCost(selectedNumber.monthlyCost, selectedNumber.currency, locale)}/month for the number.`}
          </p>
        </div>
      ) : null}
      <div className="rounded-xl border border-teal-200 bg-teal-50 p-4">
        <p className="text-sm font-medium text-teal-950">
          {isAr
            ? "موافقة المشغّل مطلوبة قبل تفعيل الرسائل في الولايات المتحدة."
            : "Carrier approval is required before live US texting."}
        </p>
        <p className="mt-2 text-sm leading-6 text-teal-800">
          {hosted
            ? isAr
              ? "سيُحفظ الرقم المختار مع إيقاف الإرسال. بعد هذه الخطوة، أكمل البيانات القانونية وبيانات الموافقة للعيادة في إعدادات الرسائل؛ ويراجعها OpenVPM قبل أي تقديم للمشغّل يترتب عليه رسوم."
              : "The selected number will be saved with sending off. After this step, complete the clinic's legal and consent details in Messaging settings; OpenVPM reviews them before any fee-bearing carrier submission."
            : isAr
              ? "سيُحفظ الرقم المختار مع إيقاف الإرسال. بعد هذه الخطوة، أكمل البيانات القانونية وبيانات الموافقة للعيادة في إعدادات الرسائل؛ ويجب أن يُنهي المسؤول تفعيل المشغّل قبل الإرسال."
              : "The selected number will be saved with sending off. After this step, complete the clinic's legal and consent details in Messaging settings; your administrator must finish carrier activation before sending."}
        </p>
      </div>
      <label className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
        <input
          type="checkbox"
          checked={chargeAcknowledged}
          onChange={(event) => setChargeAcknowledged(event.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-amber-400"
        />
        <span>
          {isAr
            ? "أفوّض الرسوم الأولية والشهرية المحددة أعلاه لهذا الرقم. تبقى الرسائل متوقفة حتى تُفعَّل موافقة المشغّل ويفعّل المسؤول الإرسال."
            : "I authorize the exact upfront and monthly provider charges shown above for this selected number. Texting stays off until carrier approval is active and an administrator enables sending."}
        </span>
      </label>
    </div>
  );
}

function DoneStep({
  sender,
  hosted,
}: {
  sender: string | null;
  hosted: boolean;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
        <p className="flex items-center gap-2 text-sm font-medium text-emerald-900">
          <Check className="h-4 w-4" aria-hidden="true" />
          {isAr
            ? "تم قبول طلب الرقم؛ يبقى الإرسال متوقفاً"
            : "Number order accepted; sending remains off"}
        </p>
        <p className="mt-2 text-sm leading-6 text-emerald-800">
          {isAr ? (
            <>
              <span dir="ltr">{sender ?? "رقمك"}</span> محفوظ بينما يُنهي المزوّد
              أعمال التفعيل. لم يُقدَّم تسجيل المشغّل بعد، ويبقى إرسال الرسائل
              متوقفاً حتى تُفعَّل الموافقة ويشغّله المسؤول.
            </>
          ) : (
            <>
              {sender ?? "Your number"} is saved while the provider finishes any
              activation work. Carrier registration has not been submitted yet, and
              SMS sending stays off until approval is active and an admin turns it
              on.
            </>
          )}
        </p>
      </div>
      <div className="rounded-xl border border-slate-200 p-4">
        <p className="text-sm font-medium text-slate-950">
          {isAr ? "التالي: موافقة المشغّل" : "Next: carrier approval"}
        </p>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          {hosted
            ? isAr
              ? "أكمل نموذج تسجيل المشغّلين الأمريكيين في إعدادات الرسائل، وسيراجعه OpenVPM ويقدّمه. يبقى الإرسال المستضاف متوقفاً حتى تُعتمد العيادة وفرع واحد صراحةً للتجربة؛ وبعد الموافقة تحقق من خلال سير عمل حالي لعميل موافق."
              : "Complete the US carrier registration form in Messaging settings. OpenVPM will review and submit it. Hosted sending remains off until the clinic and one location are explicitly approved for the pilot; after approval, validate through a current consented client workflow."
            : isAr
              ? "أكمل نموذج تسجيل المشغّلين الأمريكيين في إعدادات الرسائل. يجب أن يُنهي المسؤول تفعيل المزوّد قبل تشغيل الإرسال؛ وبعد الموافقة تحقق من خلال سير عمل حالي لعميل موافق."
              : "Complete the US carrier registration form in Messaging settings. Your administrator must finish provider activation before enabling sending; after approval, validate through a current consented client workflow."}
        </p>
      </div>
    </div>
  );
}

function continueLabel({
  step,
  mode,
  eligibility,
  numbers,
  isAr,
}: {
  step: Step;
  mode: MessagingSetupMode;
  eligibility: { eligible: boolean; detail?: string } | null;
  numbers: SearchNumber[];
  isAr: boolean;
}) {
  if (step === "choose") return isAr ? "متابعة" : "Continue";
  if (step === "confirm" && mode === "host" && eligibility === null) {
    return isAr ? "التحقق من الأهلية" : "Check eligibility";
  }
  if (step === "confirm" && mode === "buy" && numbers.length === 0) {
    return isAr ? "البحث عن أرقام" : "Search numbers";
  }
  if (step === "registration") {
    return isAr ? "شراء الرقم وبدء الإعداد" : "Purchase number and start setup";
  }
  if (step === "done") return isAr ? "تم" : "Done";
  return isAr ? "متابعة" : "Continue";
}

"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import {
  PRACTICE_NAME_MAX_LENGTH,
  STAFF_LICENSE_NUMBER_MAX_LENGTH,
} from "@/lib/settings-policy";
import type { StepHandle } from "../journey-types";
import { useTranslation } from "@/lib/i18n";
import { regionDefaults } from "@/lib/locale/format";
import {
  CLINIC_REGION_OPTIONS,
  CLINIC_TIMEZONES,
  isClinicRegionCode,
  type ClinicRegionCode,
} from "@/lib/locale/clinic-regions";

const selectClass =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

/**
 * Step 1: capture the clinic name, country, and timezone. Continue saves them
 * with updatePractice (which also fills in currency and tax from the country).
 */
export function PracticeBasicsStep({
  register,
}: {
  register: (h: StepHandle) => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const {
    data: practice,
    isLoading,
    error,
    refetch,
  } = trpc.settings.getPractice.useQuery();
  const {
    data: clinicalProfile,
    isLoading: isClinicalProfileLoading,
    error: clinicalProfileError,
    refetch: refetchClinicalProfile,
  } = trpc.settings.getMyClinicalProfile.useQuery();
  const updatePractice = trpc.settings.updatePractice.useMutation();
  const updateClinicalProfile =
    trpc.settings.updateMyClinicalProfile.useMutation();

  const [name, setName] = useState("");
  const [country, setCountry] = useState<ClinicRegionCode | "">("");
  const [timezone, setTimezone] = useState("America/New_York");
  const [ownerRole, setOwnerRole] = useState<
    "veterinarian" | "non_clinical" | ""
  >("");
  const [licenseNumber, setLicenseNumber] = useState("");
  const [ownerRoleMissing, setOwnerRoleMissing] = useState(false);
  const [countryMissing, setCountryMissing] = useState(false);
  const [filled, setFilled] = useState(false);
  const trimmedName = name.trim();
  const practiceNameInvalid =
    trimmedName.length > 0 && trimmedName.length > PRACTICE_NAME_MAX_LENGTH;

  // Prefill once from the saved practice without stomping later edits.
  useEffect(() => {
    if (filled || !practice || !clinicalProfile) return;
    setName(practice.name ?? "");
    const savedCountry = practice.country?.toUpperCase() ?? "";
    setCountry(
      practice.jurisdictionConfirmed && isClinicRegionCode(savedCountry)
        ? savedCountry
        : "",
    );
    setTimezone(practice.timezone ?? "America/New_York");
    setOwnerRole(clinicalProfile.isVeterinarian ? "veterinarian" : "");
    setLicenseNumber(clinicalProfile.licenseNumber ?? "");
    setFilled(true);
  }, [practice, clinicalProfile, filled]);

  useEffect(() => {
    register({
      async onContinue() {
        if (
          error ||
          clinicalProfileError ||
          isLoading ||
          isClinicalProfileLoading
        )
          return false;
        if (practiceNameInvalid) return false;
        // Report every missing required choice at once instead of silently
        // refusing to continue.
        setCountryMissing(!country);
        setOwnerRoleMissing(!ownerRole);
        if (!country || !ownerRole) return false;
        // Country and time zone are required and must be saved even when the
        // practice name field was left blank (the name is optional here).
        await updatePractice.mutateAsync({
          ...(trimmedName ? { name: trimmedName } : {}),
          country,
          timezone,
          jurisdictionSource: "onboarding",
        });
        await updateClinicalProfile.mutateAsync({
          isVeterinarian: ownerRole === "veterinarian",
          licenseNumber:
            ownerRole === "veterinarian" && licenseNumber.trim()
              ? licenseNumber.trim()
              : undefined,
        });
        return true;
      },
    });
  }, [
    register,
    error,
    clinicalProfileError,
    isLoading,
    isClinicalProfileLoading,
    trimmedName,
    practiceNameInvalid,
    country,
    timezone,
    ownerRole,
    licenseNumber,
    updatePractice,
    updateClinicalProfile,
  ]);

  if (error || clinicalProfileError) {
    return (
      <OnboardingStepError
        title={
          isAr
            ? "تعذّر تحميل بيانات العيادة"
            : "Practice details could not load"
        }
        message={
          isAr
            ? "تحقّق من الاتصال ثم أعد المحاولة."
            : (error ?? clinicalProfileError)!.message
        }
        retryLabel={isAr ? "إعادة المحاولة" : "Retry"}
        onRetry={() => {
          void refetch();
          void refetchClinicalProfile();
        }}
      />
    );
  }

  if (isLoading || isClinicalProfileLoading) {
    return (
      <div
        role="status"
        aria-label={isAr ? "جارٍ تحميل بيانات العيادة" : "Loading practice details"}
        className="flex items-center justify-center py-10"
      >
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <p className="text-sm leading-6 text-slate-600">
        {isAr
          ? "هذه عيادتك، وهذه بياناتك. أضف بعض المعلومات الأساسية ليناسبك OpenVPM. يمكنك تغيير كل ذلك لاحقًا من الإعدادات."
          : "This is your clinic, and your data. Add a few basics so OpenVPM feels right. You can change all of this later in settings."}
      </p>

      <FormField
        label={isAr ? "اسم العيادة" : "Practice name"}
        htmlFor="ob-practice-name"
      >
        <Input
          id="ob-practice-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={PRACTICE_NAME_MAX_LENGTH}
          aria-invalid={practiceNameInvalid || undefined}
          aria-describedby={
            practiceNameInvalid ? "ob-practice-name-error" : undefined
          }
          placeholder={isAr ? "عيادة الحي البيطرية" : "Neighborhood Veterinary"}
          autoFocus
        />
        {practiceNameInvalid ? (
          <p id="ob-practice-name-error" className="text-xs text-destructive">
            {isAr
              ? `يجب ألا يتجاوز اسم العيادة ${PRACTICE_NAME_MAX_LENGTH} حرفًا.`
              : `Practice name must be at most ${PRACTICE_NAME_MAX_LENGTH} characters.`}
          </p>
        ) : null}
      </FormField>

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={isAr ? "الدولة" : "Country"} htmlFor="ob-country">
          <select
            id="ob-country"
            className={selectClass}
            value={country}
            aria-invalid={countryMissing || undefined}
            aria-describedby={countryMissing ? "ob-country-error" : undefined}
            onChange={(event) => {
              const nextCountry = event.target.value;
              setCountryMissing(false);
              if (!isClinicRegionCode(nextCountry)) {
                setCountry("");
                return;
              }
              setCountry(nextCountry);
              setTimezone(regionDefaults(nextCountry).timezone);
            }}
            required
          >
            <option value="">
              {isAr ? "اختر دولة العيادة" : "Choose your clinic country"}
            </option>
            {CLINIC_REGION_OPTIONS.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </select>
          {countryMissing ? (
            <p id="ob-country-error" className="text-xs text-destructive">
              {isAr
                ? "اختر دولة العيادة لضبط العملة والضريبة."
                : "Choose your clinic country to set currency and tax."}
            </p>
          ) : null}
        </FormField>

        <FormField
          label={isAr ? "المنطقة الزمنية" : "Time zone"}
          htmlFor="ob-timezone"
        >
          <select
            id="ob-timezone"
            className={selectClass}
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            dir="ltr"
          >
            {CLINIC_TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </FormField>
      </div>

      {country && country !== "US" ? (
        <div className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>
            {isAr
              ? "الإطلاق المدعوم مع الشركاء يقتصر حاليًا على العيادات الأمريكية. مساحة العمل هذه للتقييم بالبيانات التجريبية فقط حتى تُدعم منطقتك."
              : "The supported design-partner rollout is currently limited to US clinics. This workspace is for sample-data evaluation only until your region is supported."}
          </p>
        </div>
      ) : null}

      <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
        <FormField
          label={isAr ? "دورك في العيادة" : "Your clinic role"}
          htmlFor="ob-owner-role"
          description={
            isAr
              ? "صلاحيات الإدارة وتوقيع الطبيب البيطري منفصلان. يمكن لمالك العيادة استخدام نفس الحساب للاثنين."
              : "Administrative access and veterinarian sign-off are separate. A clinic owner can use this same login for both."
          }
        >
          <select
            id="ob-owner-role"
            className={selectClass}
            value={ownerRole}
            aria-invalid={ownerRoleMissing || undefined}
            aria-describedby={
              ownerRoleMissing ? "ob-owner-role-error" : undefined
            }
            onChange={(event) => {
              setOwnerRole(
                event.target.value as "veterinarian" | "non_clinical" | "",
              );
              setOwnerRoleMissing(false);
            }}
          >
            <option value="">{isAr ? "اختر دورك" : "Choose your role"}</option>
            <option value="veterinarian">
              {isAr ? "أنا طبيب بيطري" : "I am a veterinarian"}
            </option>
            <option value="non_clinical">
              {isAr ? "أدير العيادة أو أدعمها" : "I manage or support the clinic"}
            </option>
          </select>
        </FormField>
        {ownerRoleMissing ? (
          <p id="ob-owner-role-error" className="text-xs text-destructive">
            {isAr
              ? "اختر دورك في العيادة حتى تُسند الزيارات بأمان."
              : "Choose your clinic role so visits are assigned safely."}
          </p>
        ) : null}
        {ownerRole === "veterinarian" ? (
          <FormField
            label={
              isAr
                ? "رقم ترخيص مزاولة المهنة البيطرية (اختياري)"
                : "Veterinary license number (optional)"
            }
            htmlFor="ob-license-number"
          >
            <Input
              id="ob-license-number"
              value={licenseNumber}
              onChange={(event) => setLicenseNumber(event.target.value)}
              maxLength={STAFF_LICENSE_NUMBER_MAX_LENGTH}
              placeholder={isAr ? "رقم الترخيص" : "State license number"}
            />
          </FormField>
        ) : null}
      </div>
    </div>
  );
}

function OnboardingStepError({
  title,
  message,
  retryLabel,
  onRetry,
}: {
  title: string;
  message: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <div>
          <p className="font-medium text-destructive">{title}</p>
          <p className="mt-1 text-slate-600">{message}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="mt-3"
          >
            {retryLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

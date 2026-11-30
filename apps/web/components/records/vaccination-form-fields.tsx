import { useEffect, useId, type Dispatch, type SetStateAction } from "react";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/lib/i18n";
import {
  isRabiesVaccineName,
  VACCINATION_LICENSED_DURATION_MAX_MONTHS,
  VACCINATION_LICENSED_DURATION_MIN_MONTHS,
  VACCINATION_LOT_NUMBER_MAX_LENGTH,
  VACCINATION_MANUFACTURER_MAX_LENGTH,
  VACCINATION_NAME_MAX_LENGTH,
  VACCINATION_PRODUCT_NAME_MAX_LENGTH,
  VACCINATION_RABIES_TAG_MAX_LENGTH,
  isVaccinationOptionalDateInputValid,
  isVaccinationOptionalTextInputValid,
  isVaccinationRequiredTextInputValid,
} from "@/lib/records/vaccination-policy";

export type VaccinationFormState = {
  vaccineName: string;
  productName: string;
  lotNumber: string;
  manufacturer: string;
  productExpirationDate: string;
  doseType: "" | "initial" | "booster";
  licensedDurationMonths: string;
  rabiesTagNumber: string;
  supervisingVeterinarianId: string;
  nextDueDate: string;
};

export type VaccinationProviderOption = {
  id: string;
  name: string;
  licenseNumber: string | null;
};

export function initialVaccinationForm(): VaccinationFormState {
  return {
    vaccineName: "",
    productName: "",
    lotNumber: "",
    manufacturer: "",
    productExpirationDate: "",
    doseType: "",
    licensedDurationMonths: "",
    rabiesTagNumber: "",
    supervisingVeterinarianId: "",
    nextDueDate: "",
  };
}

export function isVaccinationFormValid(form: VaccinationFormState): boolean {
  const duration = Number(form.licensedDurationMonths);
  const baseValid =
    isVaccinationRequiredTextInputValid(
      form.vaccineName,
      VACCINATION_NAME_MAX_LENGTH,
    ) &&
    isVaccinationOptionalTextInputValid(
      form.productName,
      VACCINATION_PRODUCT_NAME_MAX_LENGTH,
    ) &&
    isVaccinationOptionalTextInputValid(
      form.lotNumber,
      VACCINATION_LOT_NUMBER_MAX_LENGTH,
    ) &&
    isVaccinationOptionalTextInputValid(
      form.manufacturer,
      VACCINATION_MANUFACTURER_MAX_LENGTH,
    ) &&
    isVaccinationOptionalTextInputValid(
      form.rabiesTagNumber,
      VACCINATION_RABIES_TAG_MAX_LENGTH,
    ) &&
    isVaccinationOptionalDateInputValid(form.productExpirationDate) &&
    isVaccinationOptionalDateInputValid(form.nextDueDate);
  if (!baseValid || !isRabiesVaccineName(form.vaccineName)) return baseValid;

  return (
    isVaccinationRequiredTextInputValid(
      form.productName,
      VACCINATION_PRODUCT_NAME_MAX_LENGTH,
    ) &&
    isVaccinationRequiredTextInputValid(
      form.manufacturer,
      VACCINATION_MANUFACTURER_MAX_LENGTH,
    ) &&
    isVaccinationRequiredTextInputValid(
      form.lotNumber,
      VACCINATION_LOT_NUMBER_MAX_LENGTH,
    ) &&
    Boolean(form.productExpirationDate) &&
    Boolean(form.nextDueDate) &&
    Boolean(form.doseType) &&
    Number.isInteger(duration) &&
    duration >= VACCINATION_LICENSED_DURATION_MIN_MONTHS &&
    duration <= VACCINATION_LICENSED_DURATION_MAX_MONTHS &&
    Boolean(form.supervisingVeterinarianId)
  );
}

/**
 * Rabies-certificate fields are only shown (and only validated) for rabies
 * vaccines. When the vaccine name changes away from rabies the hidden values
 * stay in form state, so submissions must drop them instead of saving data the
 * clinician can no longer see.
 */
export function vaccinationRabiesOnlyInput(form: VaccinationFormState): {
  productExpirationDate?: string;
  doseType?: "initial" | "booster";
  licensedDurationMonths?: number;
  rabiesTagNumber?: string;
  supervisingVeterinarianId?: string;
} {
  if (!isRabiesVaccineName(form.vaccineName)) return {};
  const duration = form.licensedDurationMonths.trim();
  return {
    productExpirationDate: form.productExpirationDate || undefined,
    doseType: form.doseType || undefined,
    licensedDurationMonths: duration ? Number(duration) : undefined,
    rabiesTagNumber: form.rabiesTagNumber.trim() || undefined,
    supervisingVeterinarianId: form.supervisingVeterinarianId || undefined,
  };
}

export function VaccinationFormFields({
  form,
  setForm,
  providers,
  currentUserId,
}: {
  form: VaccinationFormState;
  setForm: Dispatch<SetStateAction<VaccinationFormState>>;
  providers?: VaccinationProviderOption[];
  currentUserId?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const idPrefix = useId();
  const fieldId = (name: keyof VaccinationFormState) => `${idPrefix}-${name}`;
  const rabies = isRabiesVaccineName(form.vaccineName);
  const requiredMark = rabies ? " *" : "";
  // The provider list loads after the form opens; if the clinician typed a
  // rabies vaccine before it arrived, default the supervisor once it does.
  const currentProviderId = providers?.find(
    (provider) => provider.id === currentUserId,
  )?.id;
  useEffect(() => {
    if (!rabies || !currentProviderId) return;
    setForm((current) =>
      current.supervisingVeterinarianId
        ? current
        : { ...current, supervisingVeterinarianId: currentProviderId },
    );
  }, [currentProviderId, rabies, setForm]);
  const update = <Field extends keyof VaccinationFormState>(
    field: Field,
    value: VaccinationFormState[Field],
  ) => setForm((current) => ({ ...current, [field]: value }));

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div>
        <label
          htmlFor={fieldId("vaccineName")}
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          {isAr ? "اللقاح *" : "Vaccine *"}
        </label>
        <Input
          id={fieldId("vaccineName")}
          name="vaccineName"
          required
          value={form.vaccineName}
          maxLength={VACCINATION_NAME_MAX_LENGTH}
          onChange={(event) => {
            const vaccineName = event.target.value;
            const currentProvider = providers?.find(
              (provider) => provider.id === currentUserId,
            );
            setForm((current) => ({
              ...current,
              vaccineName,
              supervisingVeterinarianId:
                current.supervisingVeterinarianId ||
                (isRabiesVaccineName(vaccineName)
                  ? currentProvider?.id ?? ""
                  : ""),
            }));
          }}
          placeholder={isAr ? "مثال: داء الكلب (Rabies)" : "e.g. Rabies"}
        />
      </div>
      <div>
        <label
          htmlFor={fieldId("productName")}
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          {isAr ? "اسم المنتج" : "Product name"}
          {requiredMark}
        </label>
        <Input
          id={fieldId("productName")}
          name="productName"
          required={rabies}
          value={form.productName}
          maxLength={VACCINATION_PRODUCT_NAME_MAX_LENGTH}
          onChange={(event) => update("productName", event.target.value)}
          placeholder={isAr ? "مثال: Defensor 3" : "e.g. Defensor 3"}
        />
      </div>
      <div>
        <label
          htmlFor={fieldId("nextDueDate")}
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          {isAr ? "موعد الجرعة القادمة" : "Next due"}
          {requiredMark}
        </label>
        <Input
          id={fieldId("nextDueDate")}
          name="nextDueDate"
          type="date"
          required={rabies}
          value={form.nextDueDate}
          aria-invalid={!isVaccinationOptionalDateInputValid(form.nextDueDate)}
          onChange={(event) => update("nextDueDate", event.target.value)}
        />
      </div>
      <div>
        <label
          htmlFor={fieldId("lotNumber")}
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          {isAr ? "رقم التشغيلة" : "Lot number"}
          {requiredMark}
        </label>
        <Input
          id={fieldId("lotNumber")}
          name="lotNumber"
          required={rabies}
          value={form.lotNumber}
          maxLength={VACCINATION_LOT_NUMBER_MAX_LENGTH}
          onChange={(event) => update("lotNumber", event.target.value)}
          placeholder={isAr ? "مثال: RAB-2026-04" : "e.g. RAB-2026-04"}
        />
      </div>
      <div>
        <label
          htmlFor={fieldId("manufacturer")}
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          {isAr ? "الشركة المصنّعة" : "Manufacturer"}
          {requiredMark}
        </label>
        <Input
          id={fieldId("manufacturer")}
          name="manufacturer"
          required={rabies}
          value={form.manufacturer}
          maxLength={VACCINATION_MANUFACTURER_MAX_LENGTH}
          onChange={(event) => update("manufacturer", event.target.value)}
          placeholder={isAr ? "مثال: Zoetis" : "e.g. Zoetis"}
        />
      </div>
      {rabies ? (
        <>
          <div>
            <label
              htmlFor={fieldId("productExpirationDate")}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {isAr ? "تاريخ انتهاء المنتج *" : "Product expiration *"}
            </label>
            <Input
              id={fieldId("productExpirationDate")}
              name="productExpirationDate"
              type="date"
              required
              value={form.productExpirationDate}
              onChange={(event) =>
                update("productExpirationDate", event.target.value)
              }
            />
          </div>
          <div>
            <label
              htmlFor={fieldId("doseType")}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {isAr ? "نوع الجرعة *" : "Dose type *"}
            </label>
            <select
              id={fieldId("doseType")}
              name="doseType"
              required
              value={form.doseType}
              onChange={(event) =>
                update(
                  "doseType",
                  event.target.value as VaccinationFormState["doseType"],
                )
              }
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">{isAr ? "اختر نوع الجرعة" : "Choose dose type"}</option>
              <option value="initial">{isAr ? "جرعة أولى" : "Initial dose"}</option>
              <option value="booster">{isAr ? "جرعة معززة" : "Booster dose"}</option>
            </select>
          </div>
          <div>
            <label
              htmlFor={fieldId("licensedDurationMonths")}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {isAr ? "مدة الترخيص *" : "Licensed duration *"}
            </label>
            <select
              id={fieldId("licensedDurationMonths")}
              name="licensedDurationMonths"
              required
              value={form.licensedDurationMonths}
              onChange={(event) =>
                update("licensedDurationMonths", event.target.value)
              }
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">{isAr ? "اختر المدة" : "Choose duration"}</option>
              <option value="12">{isAr ? "سنة واحدة" : "1 year"}</option>
              <option value="36">{isAr ? "3 سنوات" : "3 years"}</option>
              <option value="48">{isAr ? "4 سنوات" : "4 years"}</option>
            </select>
          </div>
          <div>
            <label
              htmlFor={fieldId("rabiesTagNumber")}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {isAr ? "رقم قلادة داء الكلب" : "Rabies tag number"}
            </label>
            <Input
              id={fieldId("rabiesTagNumber")}
              name="rabiesTagNumber"
              value={form.rabiesTagNumber}
              maxLength={VACCINATION_RABIES_TAG_MAX_LENGTH}
              onChange={(event) => update("rabiesTagNumber", event.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor={fieldId("supervisingVeterinarianId")}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {isAr ? "الطبيب البيطري المشرف *" : "Supervising veterinarian *"}
            </label>
            <select
              id={fieldId("supervisingVeterinarianId")}
              name="supervisingVeterinarianId"
              required
              value={form.supervisingVeterinarianId}
              onChange={(event) =>
                update("supervisingVeterinarianId", event.target.value)
              }
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">
                {providers
                  ? isAr ? "اختر الطبيب البيطري" : "Choose veterinarian"
                  : isAr ? "جارٍ تحميل الأطباء البيطريين..." : "Loading veterinarians..."}
              </option>
              {providers?.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name}
                  {provider.licenseNumber
                    ? isAr
                      ? ` — ترخيص ${provider.licenseNumber}`
                      : ` — License ${provider.licenseNumber}`
                    : isAr
                      ? " — رقم الترخيص غير مسجل"
                      : " — license missing"}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">
              {isAr
                ? "تتطلب شهادات داء الكلب رقم ترخيص الطبيب البيطري في إعدادات الطاقم."
                : "Rabies certificates require the veterinarian's license number in Staff settings."}
            </p>
          </div>
        </>
      ) : null}
    </div>
  );
}

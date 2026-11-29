"use client";

import { useState, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { AlertCircle, ArrowLeft, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/common/empty-state";
import { toast } from "sonner";
import {
  PATIENT_BREED_MAX_LENGTH,
  PATIENT_COLOR_MAX_LENGTH,
  PATIENT_MICROCHIP_NUMBER_MAX_LENGTH,
  PATIENT_NAME_MAX_LENGTH,
  isOptionalPatientTextValid,
  isRequiredPatientTextValid,
} from "@/lib/patients/policy";
import { PATIENT_SPECIES_OPTIONS } from "@/lib/patients/species";
import { useTranslation } from "@/lib/i18n";

function EditPatientLoadingPanel() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" />
      {isAr ? "جارٍ تحميل المريض..." : "Loading patient..."}
    </div>
  );
}

const speciesOptions = PATIENT_SPECIES_OPTIONS;

const sexOptions = [
  { value: "male", label: "Male (Intact)", labelAr: "ذكر (غير مخصي)" },
  { value: "female", label: "Female (Intact)", labelAr: "أنثى (غير معقمة)" },
  { value: "male_neutered", label: "Male (Neutered)", labelAr: "ذكر (مخصي)" },
  { value: "female_spayed", label: "Female (Spayed)", labelAr: "أنثى (معقمة)" },
] as const;

const statusOptions = [
  { value: "active", label: "Active", labelAr: "نشط" },
  { value: "inactive", label: "Inactive", labelAr: "غير نشط" },
  { value: "deceased", label: "Deceased", labelAr: "متوفى" },
] as const;

export default function EditPatientPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { data: session, status } = useSession();
  const { locale } = useTranslation();
  const isAr = locale === "ar";

  if (status === "loading") {
    return (
      <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {isAr ? "جارٍ التحقق من صلاحية الوصول إلى المريض..." : "Checking patient access..."}
      </div>
    );
  }

  if (!canManagePatientFormRole(session?.user?.role)) {
    return (
      <div className="max-w-2xl">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.push(`/patients/${params.id}`)}
          className="mb-4"
        >
          <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
          {isAr ? "العودة إلى المريض" : "Back to Patient"}
        </Button>
        <EmptyState
          icon={AlertCircle}
          title={isAr ? "إجراءات المريض للقراءة فقط" : "Patient actions are read-only"}
          description={
            isAr
              ? "يمكن فقط لأدوار الموظفين التي تملك صلاحية الكتابة على المرضى تعديل المرضى."
              : "Only staff roles with patient write access can edit patients."
          }
          action={{
            label: isAr ? "العودة إلى المريض" : "Back to Patient",
            onClick: () => router.push(`/patients/${params.id}`),
          }}
        />
      </div>
    );
  }

  return <EditPatientForm />;
}

function canManagePatientFormRole(role?: string | null): boolean {
  return (
    role === "admin" ||
    role === "veterinarian" ||
    role === "technician" ||
    role === "front_desk"
  );
}

function EditPatientForm() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { locale, dict } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const [form, setForm] = useState({
    name: "",
    species: "canine" as string,
    breed: "",
    sex: "" as string,
    dob: "",
    color: "",
    microchipNumber: "",
    status: "active" as string,
  });
  const [error, setError] = useState<string | null>(null);

  const {
    data: patient,
    isLoading,
    error: loadError,
  } = trpc.patients.getById.useQuery(
    { id: params.id },
    { enabled: !!params.id },
  );

  useEffect(() => {
    if (patient) {
      setForm({
        name: patient.name ?? "",
        species: patient.species ?? "canine",
        breed: patient.breed ?? "",
        sex: patient.sex ?? "",
        dob: patient.dob ?? "",
        color: patient.color ?? "",
        microchipNumber: patient.microchipNumber ?? "",
        status: patient.status ?? "active",
      });
    }
  }, [patient]);

  const updatePatient = trpc.patients.update.useMutation({
    onSuccess: (updatedPatient) => {
      utils.patients.getById.setData({ id: params.id }, (currentPatient) =>
        currentPatient
          ? { ...currentPatient, ...updatedPatient }
          : currentPatient,
      );
      toast.success(isAr ? "تم تحديث بيانات المريض" : "Patient updated");
      router.push(`/patients/${params.id}`);
    },
    onError: (err) => {
      toast.error(err.message);
      setError(err.message);
    },
  });

  const canSubmit =
    isRequiredPatientTextValid(form.name, PATIENT_NAME_MAX_LENGTH) &&
    isOptionalPatientTextValid(form.breed, PATIENT_BREED_MAX_LENGTH) &&
    isOptionalPatientTextValid(form.color, PATIENT_COLOR_MAX_LENGTH) &&
    isOptionalPatientTextValid(
      form.microchipNumber,
      PATIENT_MICROCHIP_NUMBER_MAX_LENGTH,
    );

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const submittedDob =
      (e.currentTarget.elements.namedItem("dob") as HTMLInputElement | null)
        ?.value ?? form.dob;

    if (!patient) {
      setError(
        isAr
          ? "حمّل بيانات المريض قبل حفظ التغييرات."
          : "Load the patient before saving changes.",
      );
      return;
    }
    if (!form.name.trim()) {
      setError(isAr ? "اسم المريض مطلوب." : "Patient name is required.");
      return;
    }
    if (!canSubmit) {
      setError(
        isAr
          ? "تحقق من الحقول المطلوبة وأطوال الحقول."
          : "Check required fields and field lengths.",
      );
      return;
    }

    updatePatient.mutate({
      id: params.id,
      name: form.name.trim(),
      species: form.species as any,
      breed: form.breed.trim() || undefined,
      sex: form.sex ? (form.sex as any) : undefined,
      dob: submittedDob || null,
      color: form.color.trim() || undefined,
      microchipNumber: form.microchipNumber.trim() || undefined,
      status: form.status as any,
    });
  };

  const updateField = (field: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  if (isLoading) {
    return <EditPatientLoadingPanel />;
  }

  if (loadError || !patient) {
    return (
      <EmptyState
        icon={AlertCircle}
        title={isAr ? "تعذّر تحميل المريض" : "Unable to load patient"}
        description={
          loadError?.message ??
          (isAr
            ? "اختر مريضًا من قائمة المرضى قبل التعديل."
            : "Choose a patient from the Patients list before editing.")
        }
        action={{
          label: isAr ? "العودة إلى المرضى" : "Back to Patients",
          onClick: () => router.push("/patients"),
          icon: ArrowLeft,
        }}
      />
    );
  }

  return (
    <div className="max-w-2xl">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => router.push(`/patients/${params.id}`)}
        className="mb-4"
      >
        <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
        {isAr ? "العودة إلى المريض" : "Back to Patient"}
      </Button>

      <h2 className="font-heading text-xl font-semibold">
        {isAr ? "تعديل المريض" : "Edit Patient"}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {isAr ? "تحديث معلومات المريض" : "Update patient information"}
      </p>

      {error && (
        <div className="mt-4 rounded-lg border border-destructive bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <div>
          <label className="text-sm font-medium" htmlFor="name">
            {isAr ? "اسم المريض *" : "Patient Name *"}
          </label>
          <Input
            id="name"
            value={form.name}
            onChange={(e) => updateField("name", e.target.value)}
            placeholder={isAr ? "اسم المريض" : "Patient name"}
            className="mt-1"
            maxLength={PATIENT_NAME_MAX_LENGTH}
            required
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="text-sm font-medium" htmlFor="species">
              {isAr ? "النوع *" : "Species *"}
            </label>
            <select
              id="species"
              value={form.species}
              onChange={(e) => updateField("species", e.target.value)}
              className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {speciesOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {isAr
                    ? (dict.patients.speciesLabels?.[opt.value] ?? opt.label)
                    : opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="breed">
              {isAr ? "السلالة" : "Breed"}
            </label>
            <Input
              id="breed"
              value={form.breed}
              onChange={(e) => updateField("breed", e.target.value)}
              placeholder={isAr ? "السلالة" : "Breed"}
              className="mt-1"
              maxLength={PATIENT_BREED_MAX_LENGTH}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="text-sm font-medium" htmlFor="sex">
              {isAr ? "الجنس" : "Sex"}
            </label>
            <select
              id="sex"
              value={form.sex}
              onChange={(e) => updateField("sex", e.target.value)}
              className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">{isAr ? "اختر الجنس..." : "Select sex..."}</option>
              {sexOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {isAr ? opt.labelAr : opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="dob">
              {isAr ? "تاريخ الميلاد" : "Date of Birth"}
            </label>
            <Input
              id="dob"
              name="dob"
              type="date"
              value={form.dob}
              onChange={(e) => updateField("dob", e.target.value)}
              className="mt-1"
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="text-sm font-medium" htmlFor="color">
              {isAr ? "اللون/العلامات" : "Color/Markings"}
            </label>
            <Input
              id="color"
              value={form.color}
              onChange={(e) => updateField("color", e.target.value)}
              placeholder={isAr ? "مثال: أسود وأبيض" : "e.g., Black and white"}
              className="mt-1"
              maxLength={PATIENT_COLOR_MAX_LENGTH}
            />
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="microchipNumber">
              {isAr ? "رقم الشريحة الإلكترونية" : "Microchip Number"}
            </label>
            <Input
              id="microchipNumber"
              value={form.microchipNumber}
              onChange={(e) => updateField("microchipNumber", e.target.value)}
              placeholder={isAr ? "معرّف الشريحة الإلكترونية" : "Microchip ID"}
              className="mt-1"
              maxLength={PATIENT_MICROCHIP_NUMBER_MAX_LENGTH}
            />
          </div>
        </div>

        <div>
          <label className="text-sm font-medium" htmlFor="status">
            {isAr ? "الحالة" : "Status"}
          </label>
          <select
            id="status"
            value={form.status}
            onChange={(e) => updateField("status", e.target.value)}
            className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {statusOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {isAr ? opt.labelAr : opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex gap-3 pt-4">
          <Button
            type="submit"
            disabled={!canSubmit || updatePatient.isPending}
          >
            {updatePatient.isPending
              ? isAr
                ? "جارٍ الحفظ..."
                : "Saving..."
              : isAr
                ? "حفظ التغييرات"
                : "Save Changes"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => router.push(`/patients/${params.id}`)}
          >
            {isAr ? "إلغاء" : "Cancel"}

          </Button>
        </div>
      </form>
    </div>
  );
}

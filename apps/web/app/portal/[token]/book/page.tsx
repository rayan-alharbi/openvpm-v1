"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { AlertCircle, PawPrint } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { EmptyState } from "@/components/common/empty-state";
import {
  isPortalBookingReasonValid,
  isPortalBookingStartWithinBounds,
  PORTAL_BOOKING_REASON_MAX_LENGTH,
  portalBookingTimeBounds,
} from "@/lib/portal/booking";
import { formatPortalDate, formatPortalDateInput } from "@/lib/portal/date";
import { useTranslation } from "@/lib/i18n";

/** Current wall-clock "HH:MM" in the practice timezone (24h). */
function currentTimeInZone(timeZone?: string | null): string {
  const options: Intl.DateTimeFormatOptions = {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  try {
    return new Intl.DateTimeFormat("en-GB", {
      ...options,
      timeZone: timeZone ?? undefined,
    }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat("en-GB", options).format(new Date());
  }
}

/** Arabic wording for the request errors the portal router can return. */
function localizedRequestError(message: string, isAr: boolean): string {
  if (!isAr) return message;
  if (/future/i.test(message)) return "اختر تاريخًا ووقتًا في المستقبل.";
  if (/choose a time between/i.test(message)) {
    return "اختر وقتًا ضمن ساعات الحجز الإلكتروني.";
  }
  return "تعذّر إرسال الطلب. تحقّق من البيانات وحاول مرة أخرى.";
}

export default function BookAppointmentPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formId = useId();
  const patientFieldId = `${formId}-patient`;
  const typeFieldId = `${formId}-type`;
  const locationFieldId = `${formId}-location`;
  const dateFieldId = `${formId}-date`;
  const timeFieldId = `${formId}-time`;
  const timeHelpId = `${formId}-time-help`;
  const reasonFieldId = `${formId}-reason`;
  const reasonHelpId = `${formId}-reason-help`;
  const requestErrorId = `${formId}-request-error`;

  const client = trpc.portal.getClient.useQuery({});
  const types = trpc.portal.getAppointmentTypes.useQuery({});
  const request = trpc.portal.requestAppointment.useMutation();

  const [patientId, setPatientId] = useState("");
  const [typeId, setTypeId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [preferredDate, setPreferredDate] = useState("");
  const [preferredTime, setPreferredTime] = useState("");
  const [reason, setReason] = useState("");

  const appointmentTypesMissing =
    !types.isLoading && !types.error && !types.data;
  const appointmentTypesUnavailable =
    Boolean(types.error) || appointmentTypesMissing;
  const verifiedAppointmentTypes =
    types.error || appointmentTypesMissing || !types.data ? null : types.data;
  const appointmentTypes = verifiedAppointmentTypes ?? [];
  const selectedType = verifiedAppointmentTypes?.find((t) => t.id === typeId);
  const selectedDurationMinutes = selectedType?.durationMinutes ?? 30;
  const timeBounds = portalBookingTimeBounds(selectedDurationMinutes);
  const hasValidBookingWindow = Boolean(timeBounds.maxTime);
  const hasValidPreferredTime = isPortalBookingStartWithinBounds(
    preferredTime,
    selectedDurationMinutes
  );
  const hasValidAppointmentType = Boolean(typeId && selectedType);
  const hasValidReason = isPortalBookingReasonValid(reason);
  const showTimeBoundsError =
    preferredTime !== "" && hasValidBookingWindow && !hasValidPreferredTime;

  // Suggested request times for the chosen date.
  const slotsEnabled =
    !!preferredDate && hasValidAppointmentType && !!locationId;
  const slots = trpc.portal.availableSlots.useQuery(
    {
      date: preferredDate,
      durationMinutes: selectedDurationMinutes,
      typeId: typeId || undefined,
      locationId: locationId || undefined
    },
    { enabled: !!preferredDate && hasValidAppointmentType && !!locationId }
  );

  useEffect(() => {
    if (client.data?.locations.length === 1 && !locationId) {
      setLocationId(client.data.locations[0]!.id);
    }
  }, [client.data, locationId]);
  // A disabled query (no visit type or location yet) has no data; that is not
  // a load failure and must not show the "could not be loaded" error.
  const slotsUnavailable = Boolean(
    slotsEnabled &&
      preferredDate &&
      !slots.isLoading &&
      (Boolean(slots.error) || !slots.data)
  );

  const loadingLabel = isAr ? "جارٍ تحميل نموذج الحجز" : "Loading booking form";
  if (client.isLoading) {
    return (
      <div
        className="flex items-center justify-center py-20"
        role="status"
        aria-label={loadingLabel}
      >
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (client.error || !client.data) {
    return (
      <div className="max-w-xl">
        <EmptyState
          className="py-12"
          icon={AlertCircle}
          title={isAr ? "تعذّر تحميل نموذج الحجز" : "Unable to load booking form"}
          description={
            isAr
              ? "رابط البوابة غير صالح أو منتهي الصلاحية. تواصل مع عيادتك البيطرية للحصول على رابط جديد."
              : "This portal link is invalid or has expired. Please contact your veterinary clinic for a new link."
          }
          action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => void client.refetch() }}
        />
      </div>
    );
  }

  const clientData = client.data;
  if (clientData.locations.length === 0) {
    return (
      <div className="max-w-xl">
        <EmptyState
          className="py-12"
          icon={AlertCircle}
          title={isAr ? "طلبات المواعيد غير متاحة" : "Appointment requests are unavailable"}
          description={
            isAr
              ? "لم تُعِدّ العيادة موقعًا نشطًا للحجز. تواصل مع العيادة مباشرة."
              : "The clinic has not configured an active scheduling location. Please contact the clinic directly."
          }
        />
      </div>
    );
  }

  if (types.isLoading) {
    return (
      <div
        className="flex items-center justify-center py-20"
        role="status"
        aria-label={loadingLabel}
      >
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (appointmentTypesUnavailable || appointmentTypes.length === 0) {
    return (
      <div className="max-w-xl">
        <EmptyState
          className="py-12"
          icon={AlertCircle}
          title={isAr ? "طلبات المواعيد غير متاحة" : "Appointment requests are unavailable"}
          description={
            isAr
              ? "لم تُتِح العيادة أي أنواع زيارات نشطة. تواصل مع العيادة مباشرة."
              : "The clinic has not made any active visit types available. Please contact the clinic directly."
          }
          action={
            types.error
              ? { label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => void types.refetch() }
              : undefined
          }
        />
      </div>
    );
  }

  const selectedLocation = clientData.locations.find(
    (location) => location.id === locationId,
  );
  const today = formatPortalDateInput(new Date(), clientData.timezone);
  const pets = clientData.patients;
  const selectedPet = pets.find((pet) => pet.id === patientId);
  // The router rejects past start times; catch them before submit (a typed
  // date can bypass the input's min, and earlier hours today are in the past).
  const isPreferredStartInPast = Boolean(
    preferredDate &&
      (preferredDate < today ||
        (preferredDate === today &&
          preferredTime !== "" &&
          preferredTime <= currentTimeInZone(clientData.timezone)))
  );
  const preferredDateLabel = preferredDate
    ? formatPortalDate(preferredDate, undefined, undefined, locale)
    : "";
  const canSubmit = Boolean(
    patientId &&
    selectedLocation &&
    preferredDate &&
    hasValidAppointmentType &&
    hasValidPreferredTime &&
    hasValidReason &&
    !isPreferredStartInPast &&
    !request.isPending
  );

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    request.mutate({
      patientId,
      typeId,
      locationId,
      preferredDate,
      preferredTime,
      reason: reason.trim(),
    });
  }

  if (request.data?.success) {
    return (
      <div className="text-center py-16" role="status">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <svg className="h-6 w-6" aria-hidden="true" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
          </svg>
        </div>
        <h1 className="text-xl font-bold text-foreground mb-2">
          {isAr ? "تم إرسال الطلب!" : "Request sent!"}
        </h1>
        <p className="text-muted-foreground max-w-sm mx-auto mb-6">{request.data.message}</p>
        <div className="mx-auto mb-6 max-w-sm rounded-xl border border-border bg-surface p-4 text-start text-sm">
          <p className="mb-3 font-semibold text-foreground">
            {isAr ? "طلب — لم يُؤكَّد بعد" : "Requested — not yet confirmed"}
          </p>
          <dl className="space-y-2 text-muted-foreground">
            <div className="flex justify-between gap-4">
              <dt>{isAr ? "الحيوان" : "Pet"}</dt>
              <dd className="font-medium text-foreground">
                {selectedPet?.name ?? (isAr ? "الحيوان" : "Patient")}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>{isAr ? "الزيارة" : "Visit"}</dt>
              <dd className="font-medium text-foreground">
                {selectedType?.name ?? (isAr ? "موعد" : "Appointment")}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>{isAr ? "الوقت المفضّل" : "Preferred time"}</dt>
              <dd className="font-medium text-foreground tabular-data">
                {preferredDateLabel} {isAr ? "–" : "at"} {preferredTime}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>{isAr ? "العيادة" : "Clinic"}</dt>
              <dd className="text-end font-medium text-foreground">
                {selectedLocation?.name ?? (isAr ? "العيادة" : "Clinic")}
              </dd>
            </div>
          </dl>
        </div>
        <Link
          href="/portal/appointments"
          className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:text-primary/80"
        >
          {isAr ? "عرض مواعيدك" : "View your appointments"}
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-xl">
      <Link
        href="/portal/appointments"
        className="mb-6 inline-flex items-center gap-1 text-sm text-primary hover:text-primary/80"
      >
        <svg className="h-4 w-4 rtl:rotate-180" aria-hidden="true" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
        </svg>
        {isAr ? "العودة إلى المواعيد" : "Back to appointments"}
      </Link>

      <h1 className="text-2xl font-bold text-foreground mb-2">
        {isAr ? "طلب موعد" : "Request an appointment"}
      </h1>
      <p className="text-muted-foreground text-sm mb-8">
        {isAr
          ? "اختر وقتًا يناسبك، وستؤكد العيادة الوقت النهائي."
          : "Pick a time that works for you. The clinic will confirm the final time."}
      </p>

      {pets.length === 0 ? (
        <EmptyState
          className="py-10"
          icon={PawPrint}
          title={isAr ? "لا توجد حيوانات مسجّلة بعد" : "No pets on file yet"}
          description={
            isAr
              ? "ستضيف عيادتك حيواناتك هنا عند إنشاء سجلاتها."
              : "Your clinic will add pets here when they create patient records."
          }
        />
      ) : (
        <form onSubmit={submit} className="space-y-5">
          {clientData.locations.length > 1 ? (
            <div>
              <label
                htmlFor={locationFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "موقع العيادة" : "Clinic location"}
              </label>
              <select
                id={locationFieldId}
                value={locationId}
                onChange={(event) => {
                  setLocationId(event.target.value);
                  setPreferredTime("");
                }}
                required
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              >
                <option value="" disabled>
                  {isAr ? "اختر الموقع…" : "Choose a location…"}
                </option>
                {clientData.locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
              {selectedLocation?.address ? (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {selectedLocation.address}
                </p>
              ) : null}
            </div>
          ) : clientData.locations[0] ? (
            <p className="rounded-lg bg-surface px-3 py-2 text-sm text-muted-foreground">
              <span className="font-medium text-foreground">
                {clientData.locations[0].name}
              </span>
              {clientData.locations[0].address
                ? ` · ${clientData.locations[0].address}`
                : ""}
            </p>
          ) : null}

          <div>
            <label
              htmlFor={patientFieldId}
              className="block text-sm font-medium text-foreground mb-1.5"
            >
              {isAr ? "الحيوان" : "Pet"}
            </label>
            <select
              id={patientFieldId}
              value={patientId}
              onChange={(e) => setPatientId(e.target.value)}
              required
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="">{isAr ? "اختر الحيوان…" : "Select a pet…"}</option>
              {pets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor={typeFieldId}
              className="block text-sm font-medium text-foreground mb-1.5"
            >
              {isAr ? "نوع الزيارة" : "Reason for visit"}
            </label>
            <select
              id={typeFieldId}
              value={typeId}
              onChange={(e) => {
                setTypeId(e.target.value);
                setPreferredTime("");
              }}
              required
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="" disabled>
                {isAr ? "اختر نوع الزيارة…" : "Select a visit type…"}
              </option>
              {appointmentTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor={dateFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "التاريخ المفضّل" : "Preferred date"}
              </label>
              <input
                id={dateFieldId}
                type="date"
                value={preferredDate}
                onChange={(e) => {
                  setPreferredDate(e.target.value);
                  setPreferredTime("");
                }}
                min={today}
                required
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label
                htmlFor={timeFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "الوقت المفضّل" : "Preferred time"}
              </label>
              <input
                id={timeFieldId}
                type="time"
                value={preferredTime}
                onChange={(e) => setPreferredTime(e.target.value)}
                min={timeBounds.minTime}
                max={timeBounds.maxTime ?? timeBounds.minTime}
                disabled={!hasValidBookingWindow}
                aria-invalid={showTimeBoundsError}
                aria-describedby={timeHelpId}
                required
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <p
                id={timeHelpId}
                className={`mt-1.5 text-xs ${
                  showTimeBoundsError ? "text-destructive" : "text-muted-foreground"
                }`}
              >
                {timeBounds.maxTime
                  ? isAr
                    ? `اختر وقت بدء بين ${timeBounds.minTime} و${timeBounds.maxTime}.`
                    : `Choose a start time from ${timeBounds.minTime} to ${timeBounds.maxTime}.`
                  : isAr
                    ? "مدة هذه الزيارة أطول من نافذة الحجز الإلكتروني."
                    : "This visit type is longer than the online booking window."}
              </p>
              {isPreferredStartInPast && (
                <p className="mt-1 text-xs text-destructive" role="alert">
                  {isAr
                    ? "هذا الوقت مضى. اختر تاريخًا ووقتًا في المستقبل."
                    : "That time has already passed. Choose a future date and time."}
                </p>
              )}
            </div>
          </div>

          {preferredDate && slots.isLoading && (
            <p className="text-xs text-muted-foreground" role="status">
              {isAr ? "جارٍ التحقق من الأوقات المقترحة…" : "Checking suggested times…"}
            </p>
          )}

          {slotsUnavailable && (
            <p className="text-xs text-destructive" role="alert">
              {isAr
                ? "تعذّر تحميل الأوقات المقترحة. لا يزال بإمكانك إدخال وقتك المفضّل."
                : "Suggested times could not be loaded. You can still enter a preferred time."}{" "}
              <button
                type="button"
                onClick={() => void slots.refetch()}
                className="font-medium underline underline-offset-2"
              >
                {isAr ? "إعادة المحاولة" : "Try again"}
              </button>
            </p>
          )}

          {preferredDate &&
            !slots.isLoading &&
            !slots.error &&
            slots.data &&
            slots.data.length === 0 && (
              <p className="text-xs text-muted-foreground">
                {isAr
                  ? "لا توجد أوقات مقترحة متاحة لهذا التاريخ."
                  : "No suggested request times are available for this date."}
              </p>
            )}

          {preferredDate &&
            !slots.isLoading &&
            !slots.error &&
            slots.data &&
            slots.data.length > 0 && (
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-2">
                  {isAr
                    ? `الأوقات المقترحة في ${preferredDateLabel} (اضغط للاختيار)`
                    : `Suggested request times on ${preferredDateLabel} (tap to pick)`}
                </p>
                <div className="flex flex-wrap gap-2">
                  {slots.data.map((s) => (
                    <button
                      key={s.iso}
                      type="button"
                      aria-pressed={preferredTime === s.time}
                      onClick={() => setPreferredTime(s.time)}
                      className={`rounded-md border px-2.5 py-1 text-xs transition-colors tabular-data ${
                        preferredTime === s.time
                          ? "border-primary bg-primary/5 text-primary"
                          : "border-border text-muted-foreground hover:border-primary/40"
                      }`}
                    >
                      {s.time}
                    </button>
                  ))}
                </div>
              </div>
            )}

          <div>
            <label
              htmlFor={reasonFieldId}
              className="block text-sm font-medium text-foreground mb-1.5"
            >
              {isAr ? "هل هناك ما يجب أن نعرفه؟" : "Anything we should know?"}
            </label>
            <textarea
              id={reasonFieldId}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              rows={3}
              maxLength={PORTAL_BOOKING_REASON_MAX_LENGTH}
              aria-invalid={reason.length > 0 && !hasValidReason}
              aria-describedby={
                request.error ? `${reasonHelpId} ${requestErrorId}` : reasonHelpId
              }
              placeholder={
                isAr
                  ? "صف سبب الزيارة باختصار"
                  : "Briefly describe the reason for the visit"
              }
              className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <p
              id={reasonHelpId}
              className={`mt-1.5 text-xs tabular-data ${
                reason.length > 0 && !hasValidReason
                  ? "text-destructive"
                  : "text-muted-foreground"
              }`}
            >
              {reason.length > 0 && !hasValidReason
                ? isAr
                  ? "اكتب سببًا للزيارة (لا يكفي ترك مسافات فقط). "
                  : "Enter a reason for the visit (spaces alone don't count). "
                : null}
              {reason.length}/{PORTAL_BOOKING_REASON_MAX_LENGTH}
            </p>
          </div>

          {request.error && (
            <p id={requestErrorId} className="text-sm text-destructive" role="alert">
              {localizedRequestError(request.error.message, isAr)}
            </p>
          )}

          <button
            type="submit"
            disabled={!canSubmit}
            className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {request.isPending
              ? isAr
                ? "جارٍ الإرسال…"
                : "Sending…"
              : isAr
                ? "طلب موعد"
                : "Request appointment"}
          </button>
        </form>
      )}
    </div>
  );
}

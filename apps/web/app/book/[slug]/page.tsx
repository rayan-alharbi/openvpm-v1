"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { AlertCircle, CalendarX2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { EmptyState } from "@/components/common/empty-state";
import { PrevisitIntakeFields } from "@/components/booking/previsit-intake-fields";
import { BOOKING_REASON_MAX_LENGTH } from "@/lib/booking/page-config";
import {
  filterPrevisitIntakeByFieldKeys,
  preflightOnlineBookingAppointmentNote,
  type PrevisitIntake,
} from "@/lib/booking/previsit-intake";
import {
  PATIENT_SPECIES_OPTIONS,
  type PatientSpecies,
} from "@/lib/patients/species";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import { Bdi, formatDate, formatTime, useTranslation } from "@/lib/i18n";

/**
 * The clinic's calendar day. `toISOString()` is UTC, so in Saudi Arabia
 * (UTC+3) it reported yesterday between midnight and 3am; the visitor's own
 * day is also wrong when they book from abroad. Slots are offered in the
 * clinic's timezone, so the date bounds must be too (falls back to the
 * visitor's local day when the clinic timezone is unknown).
 */
function dateInputValue(d: Date, timeZone?: string | null): string {
  return formatDateInputForTimeZone(d, timeZone);
}

function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
}

const SPECIES_LABELS_AR: Partial<Record<PatientSpecies, string>> = {
  canine: "كلب",
  feline: "قطة",
  avian: "طائر",
  rabbit: "أرنب",
  reptile: "زاحف",
  equine: "خيل",
  bovine: "أبقار",
  ovine: "أغنام",
  caprine: "ماعز",
  porcine: "خنازير",
  poultry: "دواجن",
  camelid: "إبل",
  other: "أخرى",
};

export default function PublicBookingPage() {
  const params = useParams();
  const slug = (params.slug as string) ?? "";
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formId = useId();
  const typeFieldId = `${formId}-type`;
  const locationFieldId = `${formId}-location`;
  const dateFieldId = `${formId}-date`;
  const firstNameFieldId = `${formId}-first-name`;
  const lastNameFieldId = `${formId}-last-name`;
  const emailFieldId = `${formId}-email`;
  const phoneFieldId = `${formId}-phone`;
  const websiteFieldId = `${formId}-website`;
  const petNameFieldId = `${formId}-pet-name`;
  const speciesFieldId = `${formId}-species`;
  const reasonFieldId = `${formId}-reason`;
  const bookErrorId = `${formId}-book-error`;

  const page = trpc.booking.getPage.useQuery({ slug }, { enabled: !!slug });
  const book = trpc.booking.book.useMutation({
    // A rejected request is usually a slot someone else just took; refresh
    // the times so the visitor is not left picking from a stale list.
    onError: () => {
      void slots.refetch();
    },
  });

  const [typeId, setTypeId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [petName, setPetName] = useState("");
  const [species, setSpecies] = useState<PatientSpecies>("canine");
  const [reason, setReason] = useState("");
  const [intake, setIntake] = useState<PrevisitIntake>({});
  // Honeypot: hidden from humans, filled by bots.
  const [website, setWebsite] = useState("");

  const slots = trpc.booking.availableSlots.useQuery(
    { slug, date, typeId, locationId: locationId || undefined },
    { enabled: !!slug && !!date && !!typeId && !!locationId },
  );

  useEffect(() => {
    if (page.data?.locations.length === 1 && !locationId) {
      setLocationId(page.data.locations[0]!.id);
    }
  }, [locationId, page.data]);

  // Drop a chosen time once a refreshed slot list no longer offers it, so
  // the form cannot submit a time that was just taken.
  useEffect(() => {
    if (!time || !slots.data) return;
    if (!slots.data.some((slot) => slot.time === time)) setTime("");
  }, [slots.data, time]);

  const clinicTimeZone = page.data?.practice.timezone ?? null;
  const dateBounds = useMemo(() => {
    if (!page.data) return null;
    const now = new Date();
    const max = new Date(
      now.getTime() + page.data.bookingWindowDays * 24 * 60 * 60 * 1000,
    );
    return {
      min: dateInputValue(now, clinicTimeZone),
      max: dateInputValue(max, clinicTimeZone),
    };
  }, [clinicTimeZone, page.data]);
  const visitorInOtherTimeZone = useMemo(() => {
    const visitorZone = browserTimeZone();
    if (!clinicTimeZone || !visitorZone || visitorZone === clinicTimeZone) {
      return false;
    }
    const probe = new Date();
    const clock = (timeZone: string) =>
      probe.toLocaleString("en-US", { timeZone, hour12: false });
    try {
      return clock(visitorZone) !== clock(clinicTimeZone);
    } catch {
      return false;
    }
  }, [clinicTimeZone]);

  if (page.isLoading) {
    return (
      <div className="space-y-6 animate-pulse" role="status"
        aria-label={isAr ? "جارٍ تحميل صفحة الحجز" : "Loading booking page"}>
        <div className="h-28 rounded-2xl border border-border bg-card" />
        <div className="h-96 rounded-2xl border border-border bg-card" />
      </div>
    );
  }

  if (page.error || !page.data) {
    return (
      <EmptyState
        className="py-16"
        icon={AlertCircle}
        title={
          isAr
            ? "صفحة طلب المواعيد هذه غير متاحة"
            : "This appointment request page isn't available"
        }
        description={
          isAr
            ? "قد يكون الرابط غير صحيح، أو أن طلبات المواعيد الإلكترونية متوقفة. تواصل مع العيادة مباشرة."
            : "The link may be incorrect, or online appointment requests may be turned off. Please contact the clinic directly."
        }
        action={
          page.error
            ? { label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => void page.refetch() }
            : undefined
        }
      />
    );
  }

  const data = page.data;
  const accent = data.accentColor;
  const practicePhone = data.practice.phone ? (
    <Bdi>{data.practice.phone}</Bdi>
  ) : null;
  const slotLabel = (slot: { time: string; iso: string }) =>
    formatTime(slot.iso, locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: data.practice.timezone || undefined,
    });
  const requestedSlot = slots.data?.find((slot) => slot.time === time);
  const selectedType = data.types.find((t) => t.id === typeId);
  const selectedLocation = data.locations.find(
    (item) => item.id === locationId,
  );
  const appointmentNotePreflight = preflightOnlineBookingAppointmentNote({
    reason: reason.trim(),
    intake: filterPrevisitIntakeByFieldKeys(intake, data.intakeFieldKeys),
  });
  const intakeLengthError = appointmentNotePreflight.ok
    ? null
    : appointmentNotePreflight.message;
  const canSubmit = Boolean(
    date &&
    time &&
    typeId &&
    selectedLocation &&
    firstName.trim() &&
    lastName.trim() &&
    email.trim() &&
    petName.trim() &&
    reason.trim() &&
    appointmentNotePreflight.ok &&
    !book.isPending,
  );

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    book.mutate({
      slug,
      typeId,
      locationId,
      date,
      time,
      contact: {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
      },
      pet: { name: petName.trim(), species },
      reason: reason.trim(),
      intake,
      website,
    });
  }

  if (book.data?.success) {
    return (
      <div
        className="rounded-2xl border border-border bg-card p-8 shadow-card text-center"
        role="status"
      >
        <div
          className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full text-white"
          style={{ backgroundColor: accent }}
        >
          <svg
            className="h-6 w-6"
            aria-hidden="true"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M4.5 12.75l6 6 9-13.5"
            />
          </svg>
        </div>
        <h1 className="text-xl font-bold text-foreground mb-2">
          {isAr ? "تم إرسال الطلب!" : "Request sent!"}
        </h1>
        <p className="text-muted-foreground max-w-sm mx-auto">{book.data.message}</p>
        <div className="mx-auto mt-5 max-w-sm rounded-xl border border-border bg-surface p-4 text-start text-sm">
          <p className="mb-3 font-semibold text-foreground">
            {isAr ? "طلب — لم يُؤكَّد بعد" : "Requested — not yet confirmed"}
          </p>
          <dl className="space-y-2 text-muted-foreground">
            <div className="flex justify-between gap-4">
              <dt>{isAr ? "الحيوان" : "Pet"}</dt>
              <dd className="font-medium text-foreground">{petName}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>{isAr ? "الزيارة" : "Visit"}</dt>
              <dd className="font-medium text-foreground">
                {selectedType?.name ?? (isAr ? "موعد" : "Appointment")}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>{isAr ? "الوقت المفضّل" : "Preferred time"}</dt>
              <dd className="text-end font-medium text-foreground tabular-data">
                {formatDate(`${date}T12:00:00Z`, locale, {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  timeZone: "UTC",
                })}{" "}
                {isAr ? "–" : "at"}{" "}
                {requestedSlot ? slotLabel(requestedSlot) : <Bdi>{time}</Bdi>}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>{isAr ? "العيادة" : "Clinic"}</dt>
              <dd className="text-end font-medium text-foreground">
                {selectedLocation?.name ?? data.practice.name}
              </dd>
            </div>
          </dl>
        </div>
        <p className="text-muted-foreground text-sm mt-4">
          {isAr ? "أرسلنا التفاصيل إلى العيادة. لديك أسئلة؟ " : "We sent the details to the clinic. Questions? "}
          {practicePhone ? (
            <>
              {isAr ? "اتصل على " : "Call "}
              {practicePhone}.
            </>
          ) : isAr ? (
            "تواصل مع العيادة."
          ) : (
            "Contact the clinic."
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header className="rounded-2xl border border-border bg-card p-6 shadow-card">
        <div className="flex items-center gap-4">
          {data.practice.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={data.practice.logoUrl}
              alt=""
              className="h-14 w-14 rounded-xl object-cover"
            />
          ) : (
            <div
              className="flex h-14 w-14 items-center justify-center rounded-xl text-xl font-bold text-white"
              style={{ backgroundColor: accent }}
              aria-hidden="true"
            >
              {data.practice.name.charAt(0)}
            </div>
          )}
          <div>
            <h1 className="text-xl font-bold text-foreground">
              {data.practice.name}
            </h1>
            <p className="text-sm text-muted-foreground">
              {selectedLocation?.address ?? data.practice.address}
              {(selectedLocation?.address ?? data.practice.address) &&
              practicePhone
                ? " · "
                : null}
              {practicePhone}
            </p>
          </div>
        </div>
        {data.welcomeText && (
          <p className="mt-4 text-sm text-muted-foreground">{data.welcomeText}</p>
        )}
      </header>

      <form
        onSubmit={submit}
        className="rounded-2xl border border-border bg-card p-6 shadow-card space-y-5"
      >
        <div>
          <h2 className="text-base font-semibold text-foreground">
            {isAr ? "طلب موعد" : "Request an appointment"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {isAr
              ? "اختر وقتًا مفضّلًا، وستراجع العيادة طلبك وتؤكد الموعد معك."
              : "Choose a preferred time. The clinic will review your request and confirm the appointment with you."}
          </p>
        </div>

        {data.locations.length > 1 ? (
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
                setTime("");
              }}
              required
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="" disabled>
                {isAr ? "اختر الموقع" : "Choose a location"}
              </option>
              {data.locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name}
                </option>
              ))}
            </select>
            {selectedLocation?.address ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {selectedLocation.address}
              </p>
            ) : null}
          </div>
        ) : data.locations[0] ? (
          <p className="rounded-lg bg-surface px-3 py-2 text-sm text-muted-foreground">
            <span className="font-medium text-foreground">
              {data.locations[0].name}
            </span>
            {data.locations[0].address ? ` · ${data.locations[0].address}` : ""}
          </p>
        ) : null}

        <div>
          <label
            htmlFor={typeFieldId}
            className="block text-sm font-medium text-foreground mb-1.5"
          >
            {isAr ? "ما الذي تحتاجه؟" : "What do you need?"}
          </label>
          <select
            id={typeFieldId}
            value={typeId}
            onChange={(e) => {
              setTypeId(e.target.value);
              setTime("");
            }}
            required
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="" disabled>
              {isAr ? "اختر نوع الزيارة" : "Choose a visit type"}
            </option>
            {data.types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.durationMinutes} {isAr ? "دقيقة" : "min"})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor={dateFieldId}
            className="block text-sm font-medium text-foreground mb-1.5"
          >
            {isAr ? "اختر اليوم" : "Pick a day"}
          </label>
          <input
            id={dateFieldId}
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setTime("");
            }}
            min={dateBounds?.min}
            max={dateBounds?.max}
            required
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>

        {date && typeId && locationId && (
          <fieldset>
            <legend className="text-sm font-medium text-foreground mb-2">
              {isAr ? "اختر الوقت" : "Pick a time"}
            </legend>
            {visitorInOtherTimeZone ? (
              <p className="mb-2 text-xs text-muted-foreground">
                {isAr
                  ? "الأوقات معروضة بتوقيت العيادة المحلي."
                  : "Times are shown in the clinic's local time."}
              </p>
            ) : null}
            {slots.isLoading && (
              <p className="text-xs text-muted-foreground" role="status">
                {isAr ? "جارٍ التحقق من الأوقات المقترحة…" : "Checking suggested times…"}
              </p>
            )}
            {!slots.isLoading && slots.error && (
              <p className="text-xs text-destructive" role="alert">
                {isAr
                  ? "تعذّر تحميل الأوقات المقترحة."
                  : "Suggested times could not be loaded."}{" "}
                <button
                  type="button"
                  onClick={() => void slots.refetch()}
                  className="font-medium underline underline-offset-2"
                >
                  {isAr ? "إعادة المحاولة" : "Please try again."}
                </button>
              </p>
            )}
            {!slots.isLoading &&
              !slots.error &&
              slots.data &&
              slots.data.length === 0 && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <CalendarX2 className="h-4 w-4" aria-hidden="true" />
                  {isAr
                    ? "لا توجد أوقات مقترحة في ذلك اليوم. جرّب تاريخًا آخر."
                    : "No suggested request times that day. Try another date."}
                </div>
              )}
            {!slots.isLoading &&
              !slots.error &&
              slots.data &&
              slots.data.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {slots.data.map((s) => {
                    const selected = time === s.time;
                    return (
                      <label key={s.iso} className="cursor-pointer">
                        <input
                          type="radio"
                          name={`${formId}-time`}
                          value={s.time}
                          checked={selected}
                          onChange={() => setTime(s.time)}
                          required
                          className="peer sr-only"
                        />
                        <span
                          className={`block rounded-md border px-3 py-1.5 text-sm transition-colors tabular-data peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-primary peer-focus-visible:ring-offset-2 ${
                            selected
                              ? "text-white"
                              : "border-border text-muted-foreground hover:border-foreground/40"
                          }`}
                          style={
                            selected
                              ? { backgroundColor: accent, borderColor: accent }
                              : undefined
                          }
                        >
                          {slotLabel(s)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
          </fieldset>
        )}

        <div className="border-t border-border pt-5 space-y-4">
          <p className="text-sm font-semibold text-foreground">
            {isAr ? "بياناتك" : "About you"}
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor={firstNameFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "الاسم الأول" : "First name"}
              </label>
              <input
                id={firstNameFieldId}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                required
                maxLength={128}
                autoComplete="given-name"
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label
                htmlFor={lastNameFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "اسم العائلة" : "Last name"}
              </label>
              <input
                id={lastNameFieldId}
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                required
                maxLength={128}
                autoComplete="family-name"
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor={emailFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "البريد الإلكتروني" : "Email"}
              </label>
              <input
                id={emailFieldId}
                type="email"
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                maxLength={255}
                autoComplete="email"
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label
                htmlFor={phoneFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "الجوال" : "Phone"}{" "}
                <span className="text-muted-foreground font-normal">
                  {isAr ? "(اختياري)" : "(optional)"}
                </span>
              </label>
              <input
                id={phoneFieldId}
                type="tel"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                maxLength={32}
                autoComplete="tel"
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
          </div>

          {/* Honeypot: invisible to humans, present for bots. */}
          {/* Logical offset: a physical -left offset becomes scrollable
              overflow in RTL and gave Arabic visitors a huge sideways scroll. */}
          <div className="absolute -start-[9999px] top-auto" aria-hidden="true">
            <label htmlFor={websiteFieldId}>
              Website
              <input
                id={websiteFieldId}
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor={petNameFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "اسم الحيوان" : "Pet's name"}
              </label>
              <input
                id={petNameFieldId}
                value={petName}
                onChange={(e) => setPetName(e.target.value)}
                required
                maxLength={128}
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label
                htmlFor={speciesFieldId}
                className="block text-sm font-medium text-foreground mb-1.5"
              >
                {isAr ? "نوع الحيوان" : "Pet type"}
              </label>
              <select
                id={speciesFieldId}
                value={species}
                onChange={(e) => setSpecies(e.target.value as PatientSpecies)}
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              >
                {PATIENT_SPECIES_OPTIONS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {(isAr && SPECIES_LABELS_AR[s.value]) || s.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor={reasonFieldId}
              className="block text-sm font-medium text-foreground mb-1.5"
            >
              {isAr ? "ما سبب الزيارة؟" : "What's this visit about?"}
            </label>
            <textarea
              id={reasonFieldId}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              rows={3}
              maxLength={BOOKING_REASON_MAX_LENGTH}
              aria-describedby={book.error ? bookErrorId : undefined}
              placeholder={
                isAr
                  ? "أخبرنا باختصار عمّا يحتاجه حيوانك"
                  : "Tell us a little about what your pet needs"
              }
              className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          <PrevisitIntakeFields
            enabledFieldKeys={data.intakeFieldKeys}
            value={intake}
            onChange={setIntake}
            disabled={book.isPending}
          />
          {intakeLengthError ? (
            <p className="text-sm text-destructive" role="alert">
              {intakeLengthError}
            </p>
          ) : null}
        </div>

        {book.error && (
          <p id={bookErrorId} className="text-sm text-destructive" role="alert">
            {book.error.message}
          </p>
        )}

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full rounded-lg px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 transition-opacity"
          style={{ backgroundColor: accent }}
        >
          {book.isPending
            ? isAr
              ? "جارٍ إرسال الطلب…"
              : "Sending request…"
            : selectedType
              ? isAr
                ? `طلب ${selectedType.name}`
                : `Request ${selectedType.name}`
              : isAr
                ? "طلب موعد"
                : "Request appointment"}
        </button>
        <p className="text-center text-xs text-muted-foreground">
          {isAr ? "تفضّل التحدث مع أحد؟ " : "Prefer to talk to a person? "}
          {practicePhone ? (
            <>
              {isAr ? "اتصل على " : "Call "}
              {practicePhone}.
            </>
          ) : isAr ? (
            "تواصل مع العيادة."
          ) : (
            "Contact the clinic."
          )}
        </p>
      </form>
    </div>
  );
}

"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  X,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BookingIntakeSettings } from "@/components/settings/booking-intake-settings";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useTranslation } from "@/lib/i18n";
import {
  DEFAULT_BOOKING_PAGE_CONFIG,
  isValidBookingSlug,
  BOOKING_SLUG_MAX_LENGTH,
  BOOKING_WELCOME_MAX_LENGTH,
  type BookingPageConfig,
  type BookingWeeklyHours,
} from "@/lib/booking/page-config";

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_LABELS_AR = [
  "الأحد",
  "الاثنين",
  "الثلاثاء",
  "الأربعاء",
  "الخميس",
  "الجمعة",
  "السبت",
];

const LEAD_TIME_OPTIONS = [
  { value: 0, label: "No notice needed", labelAr: "بدون إشعار مسبق" },
  { value: 60, label: "1 hour", labelAr: "ساعة واحدة" },
  { value: 240, label: "4 hours", labelAr: "4 ساعات" },
  { value: 1440, label: "1 day", labelAr: "يوم واحد" },
  { value: 2880, label: "2 days", labelAr: "يومان" },
];

const WINDOW_OPTIONS = [
  { value: 14, label: "2 weeks", labelAr: "أسبوعان" },
  { value: 30, label: "1 month", labelAr: "شهر واحد" },
  { value: 60, label: "2 months", labelAr: "شهران" },
  { value: 90, label: "3 months", labelAr: "3 أشهر" },
  { value: 180, label: "6 months", labelAr: "6 أشهر" },
];

const inputClass =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500";

export function BookingTab() {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const myPage = trpc.booking.getMyPage.useQuery();
  const types = trpc.settings.listAppointmentTypes.useQuery();
  const [publishError, setPublishError] = useState<string | null>(null);
  const save = trpc.booking.savePage.useMutation({
    onSuccess: (saved) => {
      setPublishError(null);
      toast.success(
        saved.published
          ? isAr
            ? "تم نشر صفحة طلب المواعيد"
            : "Appointment request page published"
          : isAr
            ? "تم حفظ صفحة طلب المواعيد"
            : "Appointment request page saved"
      );
      utils.booking.getMyPage.invalidate();
    },
    onError: (err) => {
      // The save was rejected: keep the local publish flag in step with the
      // server so the "makes your page public" hint does not linger.
      setPublished(Boolean(myPage.data?.page?.published));
      setPublishError(err.message);
      toast.error(err.message);
    },
  });

  const [slug, setSlug] = useState("");
  const [published, setPublished] = useState(false);
  const [config, setConfig] = useState<BookingPageConfig>(
    DEFAULT_BOOKING_PAGE_CONFIG
  );
  const [loadedFromServer, setLoadedFromServer] = useState(false);
  const [copied, setCopied] = useState<"link" | "embed" | null>(null);

  useEffect(() => {
    if (!myPage.data || loadedFromServer) return;
    setLoadedFromServer(true);
    if (myPage.data.page) {
      setSlug(myPage.data.page.slug);
      setPublished(myPage.data.page.published);
      setConfig(myPage.data.page.config);
    } else {
      setSlug(myPage.data.suggestedSlug);
    }
  }, [myPage.data, loadedFromServer]);

  const slugValid = isValidBookingSlug(slug);
  const slugCheck = trpc.booking.checkSlug.useQuery(
    { slug },
    { enabled: slugValid }
  );
  const slugTaken = slugValid && slugCheck.data ? !slugCheck.data.available : false;
  // Block saving while availability is still being checked, otherwise a fast
  // click can submit a link that is already taken by another clinic.
  const slugCheckPending = slugValid && slugCheck.isFetching;

  const origin =
    typeof window !== "undefined" ? window.location.origin : "";
  const pageUrl = `${origin}/book/${slug}`;
  const embedSnippet = `<a href="${pageUrl}">${
    isAr ? "اطلب موعداً" : "Request an appointment"
  }</a>`;
  const isLive = Boolean(myPage.data?.page?.published);
  const liveUrl = myPage.data?.page
    ? `${origin}/book/${myPage.data.page.slug}`
    : pageUrl;

  const allTypes = types.data ?? [];
  const pageSettingsUnavailable = Boolean(myPage.error) || !myPage.data;
  const appointmentTypesMissing =
    !types.isLoading && !types.error && !types.data;
  const appointmentTypesUnavailable =
    Boolean(types.error) || appointmentTypesMissing;
  const bookableSet = useMemo(
    () => new Set(config.bookableTypeIds),
    [config.bookableTypeIds]
  );

  function setHours(day: number, hours: BookingWeeklyHours[number]) {
    setConfig((c) => {
      const next = [...c.hours] as BookingWeeklyHours;
      next[day] = hours;
      return { ...c, hours: next };
    });
  }

  function toggleType(id: string) {
    setPublishError(null);
    setConfig((c) => {
      const set = new Set(c.bookableTypeIds);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      return {
        ...c,
        bookableTypeIds: allTypes.filter((t) => set.has(t.id)).map((t) => t.id),
      };
    });
  }

  async function copyText(text: string, which: "link" | "embed") {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      toast.success(isAr ? "تم النسخ" : "Copied");
      setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error(isAr ? "تعذّر النسخ" : "Could not copy");
    }
  }

  async function handleUnpublish() {
    if (
      !(await confirm({
        title: isAr
          ? "إيقاف صفحة طلب المواعيد؟"
          : "Unpublish the appointment request page?",
        description: isAr
          ? "سيتوقف الرابط ورمز QR وزر موقعك عن استقبال الطلبات حتى تعيد نشر الصفحة."
          : "Your link, QR code, and website button will stop accepting requests until you publish the page again.",
        confirmLabel: isAr ? "إيقاف النشر" : "Unpublish",
        destructive: true,
      }))
    ) {
      return;
    }
    handleSave(false);
  }

  function handleSave(nextPublished: boolean) {
    if (!slugValid || slugTaken || slugCheckPending) return;
    if (nextPublished && bookableSet.size === 0) {
      const message = isAr
        ? "اختر نوع زيارة نشطاً واحداً على الأقل قبل نشر صفحة طلب المواعيد."
        : "Select at least one active visit type before publishing the appointment request page.";
      setPublishError(message);
      toast.error(message);
      return;
    }
    // The server rejects a day whose closing time is not after its opening
    // time with a generic validation error; name the day here instead.
    const invalidDay = config.hours.findIndex(
      (day) => day !== null && day.open >= day.close
    );
    if (invalidDay !== -1) {
      const dayLabel = isAr
        ? WEEKDAY_LABELS_AR[invalidDay]
        : WEEKDAY_LABELS[invalidDay];
      const message = isAr
        ? `وقت الانتهاء يوم ${dayLabel} يجب أن يكون بعد وقت البدء.`
        : `${dayLabel}: the closing time must be after the opening time.`;
      setPublishError(message);
      toast.error(message);
      return;
    }
    setPublishError(null);
    setPublished(nextPublished);
    save.mutate({ slug, published: nextPublished, config });
  }

  if (myPage.isLoading || types.isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2
          className="h-6 w-6 animate-spin text-gray-400"
          aria-label={isAr ? "جارٍ التحميل" : "Loading"}
        />
      </div>
    );
  }

  if (pageSettingsUnavailable || appointmentTypesUnavailable) {
    return (
      <div className="space-y-3">
        {pageSettingsUnavailable ? (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-900"
          >
            <p className="text-sm font-semibold">
              {isAr
                ? "تعذّر تحميل إعدادات طلب المواعيد"
                : "Appointment request settings could not be loaded"}
            </p>
            <p className="mt-1 text-sm text-red-800">
              {isAr
                ? "لا يمكن تعديل أي شيء حتى تتوفر الإعدادات المحفوظة."
                : "Nothing can be changed until the saved settings are available."}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              disabled={myPage.isFetching}
              onClick={() => void myPage.refetch()}
            >
              {myPage.isFetching ? (
                <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />
              ) : null}
              {isAr ? "إعادة تحميل الإعدادات" : "Retry loading settings"}
            </Button>
          </div>
        ) : null}
        {appointmentTypesUnavailable ? (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-900"
          >
            <p className="text-sm font-semibold">
              {isAr
                ? "تعذّر تحميل أنواع الزيارات النشطة"
                : "Active visit types could not be loaded"}
            </p>
            <p className="mt-1 text-sm text-red-800">
              {isAr
                ? "النشر والتعديل غير متاحين حتى لا تُمسح الاختيارات المحفوظة عن طريق الخطأ."
                : "Publishing and editing are unavailable so saved selections are not accidentally erased."}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              disabled={types.isFetching}
              onClick={() => void types.refetch()}
            >
              {types.isFetching ? (
                <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />
              ) : null}
              {isAr ? "إعادة تحميل أنواع الزيارات" : "Retry loading visit types"}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
          <Globe className="h-5 w-5 text-teal-600" aria-hidden="true" />
          {isAr ? "طلبات المواعيد عبر الإنترنت" : "Online appointment requests"}
        </h2>
        <p className="text-sm text-gray-500 mt-1">
          {isAr
            ? "امنح العملاء الجدد والحاليين طريقة سهلة لطلب الوقت المناسب لهم. يصل كل طلب إلى جدولك ليراجعه فريقك ويعيّنه ويؤكده. شارك الرابط، أو اطبع رمز QR، أو أضف الزر إلى موقعك."
            : "Give new and existing clients a simple way to request a preferred appointment time. Every request lands on your schedule for your team to review, assign, and confirm. Share the link, print the QR code, or add the button to your website."}
        </p>
      </div>

      {/* Link + publish state */}
      <div className="rounded-xl border border-gray-200 p-4 space-y-3">
        <label
          htmlFor="booking-page-slug"
          className="block text-sm font-medium text-gray-700"
        >
          {isAr ? "رابط طلب المواعيد الخاص بك" : "Your appointment request link"}
        </label>
        <div className="flex items-center gap-2" dir="ltr">
          <span className="text-sm text-gray-500 shrink-0">{origin}/book/</span>
          <Input
            id="booking-page-slug"
            value={slug}
            onChange={(e) =>
              setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))
            }
            maxLength={BOOKING_SLUG_MAX_LENGTH}
            placeholder="your-clinic-name"
            className="max-w-xs"
          />
          {slug && slugValid && !slugCheck.isLoading && (
            slugCheck.error ? (
              <span className="flex items-center gap-1 text-xs text-amber-700">
                {isAr ? "تعذّر التحقق من توفر الرابط" : "Could not check availability"}
              </span>
            ) : slugTaken ? (
              <span className="flex items-center gap-1 text-xs text-red-600">
                <X className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                {isAr ? "مستخدم" : "Taken"}
              </span>
            ) : (
              <span className="flex items-center gap-1 text-xs text-emerald-600">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                {isAr ? "متاح" : "Available"}
              </span>
            )
          )}
        </div>
        {slug && !slugValid && (
          <p className="text-xs text-red-600">
            {isAr
              ? "استخدم من 3 إلى 64 حرفاً إنجليزياً صغيراً أو أرقاماً أو شرطات."
              : "Use 3 to 64 lowercase letters, numbers, and dashes."}
          </p>
        )}

        {isLive && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => copyText(liveUrl, "link")}
            >
              {copied === "link" ? (
                <Check className="h-3.5 w-3.5 me-1.5" />
              ) : (
                <Copy className="h-3.5 w-3.5 me-1.5" />
              )}
              {isAr ? "نسخ الرابط" : "Copy link"}
            </Button>
            <Button type="button" variant="outline" size="sm" asChild>
              <a href={liveUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="h-3.5 w-3.5 me-1.5" />
                {isAr ? "فتح الصفحة" : "Open page"}
              </a>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => copyText(embedSnippet, "embed")}
            >
              {copied === "embed" ? (
                <Check className="h-3.5 w-3.5 me-1.5" />
              ) : (
                <Copy className="h-3.5 w-3.5 me-1.5" />
              )}
              {isAr ? "نسخ زر الموقع" : "Copy website button"}
            </Button>
          </div>
        )}
      </div>

      {/* Hours */}
      <div className="rounded-xl border border-gray-200 p-4 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">
            {isAr ? "ساعات استقبال الطلبات" : "Request hours"}
          </h3>
          <p className="text-xs text-gray-500 mt-0.5">
            {isAr
              ? "الأوقات التي يمكن للعملاء طلبها عبر الإنترنت، بحسب المنطقة الزمنية للعيادة."
              : "When clients can request times online. Uses your practice timezone."}
          </p>
        </div>
        <div className="space-y-2">
          {WEEKDAY_LABELS.map((enLabel, day) => {
            const hours = config.hours[day];
            const label = isAr ? WEEKDAY_LABELS_AR[day]! : enLabel;
            const hoursInvalid = Boolean(hours && hours.open >= hours.close);
            return (
              <div key={enLabel} className="flex flex-wrap items-center gap-3">
                <label className="flex w-24 items-center gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={hours !== null}
                    onChange={(e) =>
                      setHours(
                        day,
                        e.target.checked
                          ? { open: "08:00", close: "18:00" }
                          : null
                      )
                    }
                    className="h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500"
                  />
                  {label}
                </label>
                {hours ? (
                  <div className="flex items-center gap-2 text-sm">
                    <input
                      type="time"
                      aria-label={
                        isAr ? `وقت البدء (${label})` : `${label} opening time`
                      }
                      value={hours.open}
                      onChange={(e) =>
                        setHours(day, { ...hours, open: e.target.value })
                      }
                      className="rounded-md border border-gray-300 px-2 py-1 text-sm"
                    />
                    <span className="text-gray-400">{isAr ? "إلى" : "to"}</span>
                    <input
                      type="time"
                      aria-label={
                        isAr ? `وقت الانتهاء (${label})` : `${label} closing time`
                      }
                      value={hours.close}
                      onChange={(e) =>
                        setHours(day, { ...hours, close: e.target.value })
                      }
                      aria-invalid={hoursInvalid || undefined}
                      className="rounded-md border border-gray-300 px-2 py-1 text-sm"
                    />
                    {hoursInvalid ? (
                      <span className="text-xs text-red-600">
                        {isAr
                          ? "يجب أن يكون الانتهاء بعد البدء"
                          : "Must close after it opens"}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <span className="text-sm text-gray-400">
                    {isAr ? "مغلق" : "Closed"}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* What can be requested */}
      <div className="rounded-xl border border-gray-200 p-4 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">
            {isAr ? "أنواع الزيارات المتاحة للطلب" : "Requestable visit types"}
          </h3>
          <p className="text-xs text-gray-500 mt-0.5">
            {isAr
              ? "اختر كل نوع زيارة نشط يمكن للعملاء طلبه عبر الإنترنت. تبقى الصفحة العامة غير متاحة حتى تختار نوعاً واحداً على الأقل."
              : "Select each active visit type clients may request online. The public page stays unavailable until at least one type is selected."}
          </p>
        </div>
        {allTypes.length === 0 ? (
          <p className="text-sm text-gray-500">
            {isAr
              ? "لا توجد أنواع مواعيد بعد. أضفها من تبويب أنواع المواعيد."
              : "No appointment types yet. Add them in the Appointment Types tab."}
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {allTypes.map((t) => (
              <label key={t.id} className="flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={bookableSet.has(t.id)}
                  onChange={() => toggleType(t.id)}
                  className="h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500"
                />
                {t.name}
                <span className="text-gray-400">
                  ({t.durationMinutes} {isAr ? "دقيقة" : "min"})
                </span>
              </label>
            ))}
          </div>
        )}
      </div>

      <BookingIntakeSettings
        selectedFieldKeys={config.intakeFieldKeys}
        onChange={(intakeFieldKeys) =>
          setConfig((current) => ({ ...current, intakeFieldKeys }))
        }
        disabled={save.isPending}
      />

      {/* Request rules */}
      <div className="rounded-xl border border-gray-200 p-4 space-y-4">
        <h3 className="text-sm font-semibold text-gray-900">
          {isAr ? "قواعد الطلب" : "Request rules"}
        </h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="booking-minimum-notice"
              className="block text-sm font-medium text-gray-700 mb-1.5"
            >
              {isAr ? "أقل مدة إشعار مسبق" : "Minimum notice"}
            </label>
            <select
              id="booking-minimum-notice"
              value={config.leadTimeMinutes}
              onChange={(e) =>
                setConfig((c) => ({
                  ...c,
                  leadTimeMinutes: Number(e.target.value),
                }))
              }
              className={inputClass}
            >
              {LEAD_TIME_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {isAr ? o.labelAr : o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="booking-window"
              className="block text-sm font-medium text-gray-700 mb-1.5"
            >
              {isAr ? "أقصى مدة للحجز مسبقاً" : "How far ahead"}
            </label>
            <select
              id="booking-window"
              value={config.bookingWindowDays}
              onChange={(e) =>
                setConfig((c) => ({
                  ...c,
                  bookingWindowDays: Number(e.target.value),
                }))
              }
              className={inputClass}
            >
              {WINDOW_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {isAr ? o.labelAr : o.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="flex items-start gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={config.allowNewClients}
            onChange={(e) =>
              setConfig((c) => ({ ...c, allowNewClients: e.target.checked }))
            }
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500"
          />
          <span>
            {isAr
              ? "السماح للعملاء الجدد بطلب المواعيد"
              : "Let new clients request appointments"}
            <span className="block text-xs text-gray-500">
              {isAr
                ? "يُضاف العملاء الجدد وحيواناتهم إلى سجلاتك تلقائياً."
                : "New clients and their pets are added to your records automatically."}
            </span>
          </span>
        </label>
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {isAr
            ? "لا تُؤكَّد الطلبات تلقائياً أبداً. يراجع فريقك الوقت المطلوب ويعيّن الطبيب والغرفة عند الحاجة ثم يؤكده من الجدول."
            : "Requests are never confirmed automatically. Your team reviews the requested time, assigns a doctor and room as needed, and confirms it from the schedule."}
        </p>
      </div>

      {/* Look and feel */}
      <div className="rounded-xl border border-gray-200 p-4 space-y-4">
        <h3 className="text-sm font-semibold text-gray-900">
          {isAr ? "المظهر" : "Look and feel"}
        </h3>
        <div>
          <label
            htmlFor="booking-welcome-message"
            className="block text-sm font-medium text-gray-700 mb-1.5"
          >
            {isAr ? "رسالة الترحيب" : "Welcome message"}{" "}
            <span className="text-gray-400 font-normal">
              {isAr ? "(اختياري)" : "(optional)"}
            </span>
          </label>
          <textarea
            id="booking-welcome-message"
            value={config.welcomeText}
            onChange={(e) =>
              setConfig((c) => ({ ...c, welcomeText: e.target.value }))
            }
            rows={2}
            maxLength={BOOKING_WELCOME_MAX_LENGTH}
            placeholder={
              isAr
                ? "ترحيب قصير يظهر أعلى صفحتك"
                : "A short hello shown at the top of your page"
            }
            className={`${inputClass} resize-none`}
          />
        </div>
        <div className="flex items-center gap-3">
          <label
            htmlFor="booking-accent-color"
            className="text-sm font-medium text-gray-700"
          >
            {isAr ? "اللون المميز" : "Accent color"}
          </label>
          <input
            id="booking-accent-color"
            type="color"
            value={config.accentColor}
            onChange={(e) =>
              setConfig((c) => ({ ...c, accentColor: e.target.value }))
            }
            className="h-8 w-14 cursor-pointer rounded border border-gray-300"
          />
        </div>
      </div>

      {/* QR code, only when live */}
      {isLive && (
        <div className="rounded-xl border border-gray-200 p-4">
          <h3 className="text-sm font-semibold text-gray-900 mb-1">
            {isAr ? "رمز QR" : "QR code"}
          </h3>
          <p className="text-xs text-gray-500 mb-3">
            {isAr
              ? "اطبعه لمكتب الاستقبال، ويمسحه العملاء لطلب زيارة."
              : "Print it for your front desk. Clients scan it to request a visit."}
          </p>
          <div className="inline-block rounded-lg bg-white p-3 border border-gray-100">
            <QRCodeSVG value={liveUrl} size={144} />
          </div>
        </div>
      )}

      {/* Actions */}
      {publishError ? (
        <p role="alert" className="text-sm text-red-700">
          {publishError}
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          onClick={() => handleSave(true)}
          disabled={!slugValid || slugTaken || slugCheckPending || save.isPending}
        >
          {save.isPending && published ? (
            <Loader2 className="h-4 w-4 me-1.5 animate-spin" />
          ) : null}
          {isLive
            ? isAr
              ? "حفظ التغييرات"
              : "Save changes"
            : isAr
              ? "نشر الصفحة"
              : "Publish page"}
        </Button>
        {isLive ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => void handleUnpublish()}
            disabled={save.isPending}
          >
            {isAr ? "إيقاف النشر" : "Unpublish"}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={() => handleSave(false)}
            disabled={!slugValid || slugTaken || slugCheckPending || save.isPending}
          >
            {isAr ? "حفظ كمسودة" : "Save draft"}
          </Button>
        )}
        {published && !isLive && !save.isPending && (
          <span className="text-xs text-gray-500">
            {isAr
              ? "النشر يجعل صفحتك متاحة للعامة فوراً."
              : "Publishing makes your page public right away."}
          </span>
        )}
      </div>
    </div>
  );
}
